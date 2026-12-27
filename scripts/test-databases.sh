#!/bin/bash
# Disposable databases on loopback. Use no host file mounts, no reused volumes.
set -euo pipefail
cd "$(dirname "$0")/.."
export TABLEPILOT_ISOLATED_WRITE_TEST=1
export TABLEPILOT_QA_PASSWORD="$(openssl rand -hex 24)"
export MYSQL_PASSWORD="$TABLEPILOT_QA_PASSWORD" POSTGRES_PASSWORD="$TABLEPILOT_QA_PASSWORD"
export MYSQL_ROOT_PASSWORD="$(openssl rand -hex 24)"
cleanup(){
 if [[ -n "${mysql_id:-}" ]]; then docker rm -fv "$mysql_id" >/dev/null; fi
 if [[ -n "${pg_id:-}" ]]; then docker rm -fv "$pg_id" >/dev/null; fi
}
trap cleanup EXIT
mysql_id=$(docker run --rm -d -p 127.0.0.1:58462:3306 -e MYSQL_ROOT_PASSWORD -e MYSQL_PASSWORD -e MYSQL_USER=tablepilot -e MYSQL_DATABASE=tablepilot mysql:8.4 --log-bin-trust-function-creators=1)
pg_id=$(docker run --rm -d -p 127.0.0.1:58463:5432 -e POSTGRES_PASSWORD -e POSTGRES_USER=tablepilot -e POSTGRES_DB=postgres postgres:17 -c ssl=off)
mysql_sql(){ docker exec -i "$mysql_id" sh -c 'MYSQL_PWD=$MYSQL_PASSWORD mysql --protocol=TCP -h127.0.0.1 -utablepilot --default-character-set=utf8mb4 tablepilot'; }
pg_sql(){ docker exec -i "$pg_id" sh -c 'PGPASSWORD=$POSTGRES_PASSWORD psql -h127.0.0.1 -v ON_ERROR_STOP=1 -Utablepilot postgres'; }
for i in {1..90}; do
 if mysql_sql <<<"SELECT 1" >/dev/null 2>&1 && pg_sql <<<"SELECT 1" >/dev/null 2>&1; then break;fi
 sleep 1
done
fixture="SELECT version(); CREATE TABLE orders(id bigint PRIMARY KEY, product varchar(80),amount numeric(20,2));
INSERT INTO orders VALUES(9007199254740993,'中文',123.45);
CREATE VIEW paid AS SELECT * FROM orders;"
mysql_sql <<<"$fixture"
pg_sql <<<"$fixture CREATE SCHEMA tp_flow; CREATE VIEW tp_flow.orders AS SELECT id FROM public.paid;"
if [[ "${1:-}" == "--delivery" ]]; then
 go test -race -count=1 -timeout 45s -v ./internal/desktop -run '^Test(Delivery.*|DelayedWindowDelivery|QueryDelivery|CancelAndDisconnect|WindowIsolation|CacheLife|PartialCache|OrderedCache|CachedExport)$'
 exit
fi
if [[ "${1:-}" == "--million" ]]; then
 export TABLEPILOT_MILLION=1
 seed="CREATE TABLE million_src(id BIGINT PRIMARY KEY,label VARCHAR(40) NOT NULL); CREATE TABLE million_dst(id BIGINT PRIMARY KEY,label VARCHAR(40) NOT NULL);"
 sparse="INSERT INTO million_dst SELECT id,CASE WHEN MOD(id,1000)=0 THEN 'old' ELSE label END FROM million_src WHERE MOD(id,10000)<>0; INSERT INTO million_dst VALUES(1000001,'extra');"
 mysql_sql <<<"$seed CREATE TABLE digits(n int); INSERT INTO digits VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9); CREATE TABLE numbers AS SELECT a.n+10*b.n+100*c.n AS n FROM digits a CROSS JOIN digits b CROSS JOIN digits c; INSERT INTO million_src SELECT a.n+1000*b.n+1,concat('row-',a.n+1000*b.n+1) FROM numbers a CROSS JOIN numbers b; $sparse"
 pg_sql <<<"$seed INSERT INTO million_src SELECT i,'row-'||i FROM generate_series(1,1000000) i; $sparse"
 go test -v -count=1 -timeout 30m ./internal/desktop -run "^TestMillionSync$"
 exit
fi
mysql_sql <<<"CREATE FUNCTION trial_fn(x INT) RETURNS INT DETERMINISTIC SQL SECURITY INVOKER RETURN x+1; CREATE PROCEDURE trial_proc(IN x INT) SQL SECURITY INVOKER SELECT x+1;"
pg_sql <<<"CREATE FUNCTION public.trial_fn(x integer) RETURNS integer LANGUAGE SQL AS 'SELECT x+1'; CREATE PROCEDURE public.trial_proc(x integer) LANGUAGE SQL AS 'SELECT x+1';"
multi="CREATE TABLE qa_multi_src(tenant VARCHAR(24) NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(tenant,n));CREATE TABLE qa_multi_dest(tenant VARCHAR(24) NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(tenant,n));INSERT INTO qa_multi_src VALUES ('a',11),('b',2),('a',10),('b',8);"
mysql_sql <<<"$multi"
pg_sql <<<"$multi"
# The clients are the real server-image binaries. Redirect only host ports
# and credential-file paths inside these disposable, unmounted containers.
docker exec -i "$mysql_id" sh -c 'MYSQL_PWD=$MYSQL_ROOT_PASSWORD mysql -uroot' <<'SQL'
CREATE DATABASE native_src;
CREATE DATABASE native_dst;
CREATE DATABASE tp_drill_verify;
GRANT ALL ON tp_drill_verify.* TO 'tablepilot'@'%';
GRANT ALL ON native_src.* TO 'tablepilot'@'%';
GRANT ALL ON native_dst.* TO 'tablepilot'@'%';
USE native_src;
CREATE TABLE demo (id INTEGER PRIMARY KEY,label TEXT);
INSERT INTO demo VALUES (43,'harbor');
SQL
pg_sql <<'SQL'
CREATE DATABASE native_src;
CREATE DATABASE native_dst;
CREATE DATABASE tp_drill_verify;
\connect native_src
CREATE TABLE demo (id INTEGER PRIMARY KEY,label TEXT);
INSERT INTO demo VALUES (43,'harbor');
SQL
export TP_MYSQL_CONTAINER="$mysql_id" TP_PG_CONTAINER="$pg_id"
export TP_DOCKER_HOST="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
go test -race -count=1 -timeout 90s ./...
if [[ "${1:-}" == "--native" ]]; then ./scripts/smoke.sh; fi
