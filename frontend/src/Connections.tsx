import { useState } from 'react'
import { FolderOpen, ShieldCheck } from 'lucide-react'
import { Dialog, DBIcon } from './ui'
import { api, message } from './bridge'
import type { Profile, Connection, Kind } from './data'

const defaults: Record<Kind, number> = { MySQL: 3306, PostgreSQL: 5432, SQLite: 0 }
const initial: Profile = {
  id: '',
  name: '',
  kind: 'MySQL',
  host: 'localhost',
  user: '',
  port: 3306,
  db: '',
  env: '开发',
  tls: true,
  remember: false,
  timeout: 30,
}
export function Connections({
  onReady,
  close,
  copy,
}: {
  onReady: (c: Connection) => void
  close: () => void
  copy?: Profile
}) {
  const [draft, set] = useState<Profile>(
    copy
      ? { ...copy, allowProduction: false, id: '', name: copy.name + ' 副本', remember: false }
      : initial,
  )
  const [pw, password] = useState(''),
    [busy, loading] = useState(''),
    [info, status] = useState(''),
    [error, fail] = useState('')
  const file = draft.kind === 'SQLite'
  const update = (v: Partial<Profile>) => {
    set({ ...draft, ...v })
    status('')
    fail('')
  }
  async function perform(test: boolean) {
    if (busy) return
    const target = {
      ...draft,
      name: draft.name.trim() || (file ? draft.db.split(/[\\/]/).pop()! : draft.db + ' @ ' + draft.host),
    }
    loading(test ? 'test' : 'save')
    status('')
    fail('')
    try {
      if (test) {
        const start = performance.now()
        const version = await api.test(target, pw)
        status(
          '连接成功 · ' +
            target.kind +
            ' ' +
            version +
            ' · ' +
            Math.round(performance.now() - start) +
            ' ms',
        )
      } else {
        const c = await api.create(target, pw)
        password('')
        onReady(c)
      }
    } catch (e) {
      fail(message(e))
    } finally {
      loading('')
    }
  }
  return (
    <Dialog busy={!!busy} title={copy ? '复制连接' : '新建连接'} close={close} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void perform(false)
        }}
      >
        <fieldset disabled={!!busy} className="body form">
          <div className="sources">
            {(Object.keys(defaults) as Kind[]).map((kind) => (
              <button
                key={kind}
                className={draft.kind === kind ? 'picked' : ''}
                type="button"
                onClick={() => {
                  if (kind !== draft.kind) {
                    password('')
                    update({
                      ...initial,
                      ssh: undefined,
                      kind,
                      port: defaults[kind],
                      db: kind === 'PostgreSQL' ? 'postgres' : '',
                      name: draft.name,
                      env: kind === 'SQLite' ? '本地' : '开发',
                    })
                  }
                }}
              >
                <DBIcon size={26} kind={kind} />
                {kind}
              </button>
            ))}
          </div>
          <div className="pair">
            <label>
              连接名称
              <input
                value={draft.name}
                onChange={(e) => update({ name: e.target.value })}
                placeholder="自动命名"
              />
            </label>
            <label>
              环境
              <select
                value={draft.env}
                onChange={(e) => update({ env: e.target.value, allowProduction: false })}
              >
                {['本地', '开发', '测试', '预发布', '生产'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          </div>
          {file ? (
            <label>
              SQLite 文件
              <div className="flex">
                <input
                  className="grow"
                  required
                  value={draft.db}
                  placeholder="选择现有数据库或输入绝对路径"
                  onChange={(e) => update({ db: e.target.value })}
                />
                <button
                  className="outline"
                  type="button"
                  onClick={async () => {
                    try {
                      const db = await api.pick()
                      if (db) update({ db })
                    } catch (e) {
                      fail(message(e))
                    }
                  }}
                >
                  <FolderOpen />
                  选择文件
                </button>
              </div>
            </label>
          ) : (
            <>
              <div className="pair">
                <label>
                  主机
                  <input
                    required
                    value={draft.host}
                    onChange={(e) => update({ host: e.target.value.trim() })}
                  />
                </label>
                <label>
                  端口
                  <input
                    type="number"
                    min="1"
                    max="65535"
                    required
                    value={draft.port || ''}
                    onChange={(e) => update({ port: +e.target.value })}
                  />
                </label>
              </div>
              <div className="pair equal">
                <label>
                  用户名
                  <input
                    required
                    autoComplete="off"
                    value={draft.user}
                    onChange={(e) => update({ user: e.target.value })}
                  />
                </label>
                <label>
                  密码
                  <input
                    type="password"
                    autoComplete="off"
                    value={pw}
                    onChange={(e) => {
                      password(e.target.value)
                      status('')
                      fail('')
                    }}
                  />
                </label>
              </div>
              <label>
                数据库
                <input
                  required
                  placeholder="输入数据库名称"
                  value={draft.db}
                  onChange={(e) => update({ db: e.target.value })}
                />
              </label>
              <div className="flex checks">
                <label>
                  <input
                    type="checkbox"
                    checked={draft.tls}
                    onChange={(e) => update({ tls: e.target.checked })}
                  />{' '}
                  TLS 验证证书和主机名
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.remember}
                    onChange={(e) => update({ remember: e.target.checked })}
                  />{' '}
                  将密码存入系统凭证服务
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={!!draft.ssh}
                    onChange={(e) =>
                      update({ ssh: e.target.checked ? { host: '', port: 22, user: '' } : undefined })
                    }
                  />{' '}
                  SSH 隧道
                </label>
              </div>
              {draft.ssh && (
                <div className="sshForm">
                  <div className="flex">
                    <label>
                      跳板机
                      <input
                        required
                        value={draft.ssh.host}
                        placeholder="bastion.example"
                        onChange={(e) => update({ ssh: { ...draft.ssh!, host: e.target.value.trim() } })}
                      />
                    </label>
                    <label>
                      端口
                      <input
                        type="number"
                        required
                        min="1"
                        max="65535"
                        value={draft.ssh.port || ''}
                        onChange={(e) => update({ ssh: { ...draft.ssh!, port: +e.target.value } })}
                      />
                    </label>
                    <label>
                      SSH 用户
                      <input
                        required
                        value={draft.ssh.user}
                        onChange={(e) => update({ ssh: { ...draft.ssh!, user: e.target.value } })}
                      />
                    </label>
                  </div>
                  <small>
                    使用 SSH Agent 中的密钥和 ~/.ssh/known_hosts。数据库主机从跳板机访问，建议保留 TLS。
                  </small>
                </div>
              )}
            </>
          )}
          {draft.env === '生产' && (
            <div className="checks">
              <label>
                <input
                  type="checkbox"
                  checked={!!draft.allowProduction}
                  onChange={(e) => update({ allowProduction: e.target.checked })}
                />
                允许按表临时解锁生产写入，操作时仍需输入连接名
              </label>
            </div>
          )}
          <div className="flex timeout">
            <ShieldCheck /> 默认只读
            <div className="grow" />
            查询超时{' '}
            <input
              type="number"
              min="1"
              max="600"
              required
              value={draft.timeout || ''}
              onChange={(e) => update({ timeout: +e.target.value })}
            />{' '}
            秒
          </div>
          <div role="status" className={'hint ' + (error ? 'failure' : info ? 'positive' : '')}>
            {error ||
              info ||
              (file
                ? '仅打开现有文件。主动进入表格编辑并确认后才会写入。'
                : draft.tls
                  ? '请使用最小权限账号。默认只保存连接配置，密码仅用于本次会话。'
                  : 'TLS 已关闭，连接数据没有传输加密。建议仅用于可信本地测试。')}
          </div>
        </fieldset>
        <footer>
          <button
            type="button"
            disabled={!!busy}
            onClick={(e) => {
              if (e.currentTarget.form?.reportValidity()) void perform(true)
            }}
          >
            {busy === 'test' ? '正在测试…' : '测试连接'}
          </button>
          <div className="grow" />
          <button type="button" disabled={!!busy} onClick={close}>
            取消
          </button>
          <button disabled={!!busy} className="primary">
            {busy === 'save' ? '连接中…' : '保存并连接'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
export function Login({
  profile,
  close,
  onReady,
  reason,
}: {
  profile: Profile
  close: () => void
  onReady: (c: Connection) => void
  reason: string
}) {
  const [pw, password] = useState(''),
    [error, fail] = useState(reason),
    [busy, set] = useState(false)
  return (
    <Dialog busy={busy} title={'连接 · ' + profile.name} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          set(true)
          try {
            onReady(await api.connect(profile.id, pw, false))
          } catch (e) {
            fail(message(e))
          } finally {
            set(false)
          }
        }}
      >
        <div className="body form">
          <span>
            {profile.ssh && 'SSH ' + profile.ssh.host + ' → '}
            {profile.user}@{profile.host}:{profile.port} / {profile.db}
          </span>
          <label>
            密码（仅本次使用）
            <input
              type="password"
              autoComplete="off"
              autoFocus
              value={pw}
              onChange={(e) => password(e.target.value)}
            />
          </label>
          {error && <div className="hint failure">{error}</div>}
        </div>
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button disabled={busy} className="primary">
            {busy ? '连接中…' : '连接'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
