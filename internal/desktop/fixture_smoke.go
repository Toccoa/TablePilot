//go:build smoke

package desktop

import _ "embed"

//go:embed sample.sql
var smokeSQL string

// NewSmoke creates a sandboxed fixture catalog for native smoke tests.
func NewSmoke(dir string) (*Service, error) {
	s, err := New(dir)
	if err != nil {
		return nil, err
	}
	if err = seedFixture(s, dir, smokeSQL); err != nil {
		Shutdown(s)
		return nil, err
	}
	return s, nil
}
