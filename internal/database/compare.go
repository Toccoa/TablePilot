package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
)

type RowDiff struct {
	Key    string    `json:"key"`
	Change Change    `json:"change"`
	Before []*string `json:"before"`
}
type Difference struct {
	First    string       `json:"first"`
	Last     string       `json:"last"`
	Count    int          `json:"count"`
	More     bool         `json:"more"`
	Columns  []EditColumn `json:"columns"`
	Rows     []RowDiff    `json:"rows"`
	Revision string       `json:"revision"`
	Equal    int          `json:"equal"`
}

func Compare(ctx context.Context, src, dst *Source, a, b Object, w Window) (Difference, *Editor, error) {
	var diff Difference
	if src.Profile.Kind != dst.Profile.Kind {
		return diff, nil, errors.New("数据同步需要相同数据库引擎")
	}
	if a.Schema == b.Schema && a.Name == b.Name && (src == dst || src.Profile.DB == dst.Profile.DB && src.Profile.Host == dst.Profile.Host && src.Profile.Port == dst.Profile.Port) {
		return diff, nil, errors.New("请选择不同的目标表")
	}
	var definitions [][]Attribute
	for _, x := range []struct {
		s *Source
		o Object
	}{{src, a}, {dst, b}} {
		table, err := x.s.scope(x.o.Schema, x.o.Name)
		if err != nil {
			return diff, nil, err
		}
		// A filtered source would make invisible rows look like requested deletes.
		if x.s.Profile.Kind == Postgres {
			var filtered bool
			if err := x.s.db.QueryRowContext(ctx, "SELECT pg_catalog.row_security_active($1::text::regclass)", table).Scan(&filtered); err != nil {
				return diff, nil, err
			}
			if filtered {
				return diff, nil, errors.New("当前角色受行级安全策略限制，不能完整比较表数据")
			}
		}
		attrs, err := x.s.Attributes(ctx, x.o.Schema, x.o.Name)
		if err != nil {
			return diff, nil, err
		}
		definitions = append(definitions, attrs)
	}
	left, pk, err := src.readWindow(ctx, a, w)
	if err != nil {
		return diff, nil, err
	}
	right, _, err := dst.readWindow(ctx, b, w)
	if err != nil {
		return diff, nil, err
	}
	if w.Limit == 0 && (left.More || right.More) {
		return diff, nil, errors.New("单表超过 500 行，已停止全表对比，避免把未读取的行判为缺失")
	}
	if !reflect.DeepEqual(left.Columns, right.Columns) {
		return diff, nil, errors.New("字段顺序、类型或约束不匹配，请先比较结构")
	}
	for _, c := range left.Columns {
		if c.Generated {
			return diff, nil, errors.New("包含生成列或受保护的自增列，暂不支持同步")
		}
	}
	if w.Limit > 0 {
		if err := alignWindows(left, right, pk, w, &diff); err != nil {
			return diff, nil, err
		}
	}
	diff.Columns = left.Columns
	diff.Rows = []RowDiff{}
	key := func(row []*string) string {
		var pk []string
		for i, c := range left.Columns {
			if c.Primary {
				pk = append(pk, *row[i])
			}
		}
		raw, _ := json.Marshal(pk)
		return string(raw)
	}
	index := map[string]int{}
	for i, row := range right.Rows {
		k := key(row)
		if _, ok := index[k]; ok {
			return diff, nil, errors.New("目标主键无法无歧义比较")
		}
		index[k] = i
	}
	seen := map[string]bool{}
	for i, row := range left.Rows {
		k := key(row)
		if seen[k] {
			return diff, nil, errors.New("源主键无法无歧义比较")
		}
		seen[k] = true
		j, ok := index[k]
		ch := Change{Op: "insert", Row: len(right.Rows) + i, Values: map[int]*string{}}
		var old []*string
		if ok {
			old = right.Rows[j]
			ch.Op = "update"
			ch.Row = j
		}
		for n, v := range row {
			if !ok || !reflect.DeepEqual(old[n], v) {
				ch.Values[n] = v
			}
		}
		if len(ch.Values) == 0 {
			diff.Equal++
			continue
		}
		diff.Rows = append(diff.Rows, RowDiff{k, ch, old})
	}
	for j, row := range right.Rows {
		if k := key(row); !seen[k] {
			diff.Rows = append(diff.Rows, RowDiff{k, Change{Op: "delete", Row: j, Values: map[int]*string{}}, row})
		}
	}
	h := sha256.New()
	enc := json.NewEncoder(h)
	for _, v := range []any{src.Profile.ID, dst.Profile.ID, left.table, right.table, left.identity, right.identity, w, definitions, left.Snapshot, right.Snapshot} {
		if err := enc.Encode(v); err != nil {
			return Difference{}, nil, err
		}
	}
	diff.Revision = fmt.Sprintf("%x", h.Sum(nil))
	return diff, right, nil
}
