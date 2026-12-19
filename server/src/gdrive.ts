/* A copy of the nightly backup in the owner's Google Drive, outside our own database.
   The owner connects once (Backup screen → Connect Google Drive). Google asks only for the "drive.file" permission:
   the app can see and change ONLY the files it made itself (its backup folder), never Gmail or any other Drive file.
   The link (a refresh token) is kept in the database's kv table, which never goes to counters. */
import crypto from 'node:crypto'
import type { Config } from './config'
import type { Repo } from './repo'

/** Google's addresses; tests point them at a fake server */
export const endpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
}
export const SCOPE = 'https://www.googleapis.com/auth/drive.file'
export const FOLDER_NAME = 'Narayana CRM backups'
const KEY = 'gdrive'
const STATE_MS = 15 * 60e3

export interface DriveLink {
  refreshToken: string; folderId: string; email?: string; connectedAt: string
  /** the last backup copied, when, and the last problem (cleared by the next copy that works) */
  lastName?: string; lastOkAt?: string; lastError?: string; lastTryAt?: string
}
export interface DriveStatus {
  /** GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set */
  available: boolean; connected: boolean; email?: string; folderUrl?: string
  lastName?: string; lastOkAt?: string; lastError?: string; keepDays: number
}

export class DriveError extends Error { constructor(msg: string, public reconnect = false) { super(msg) } }

export async function readLink(repo: Repo): Promise<DriveLink | null> {
  const raw = await repo.getKV(KEY); if (!raw) return null
  try { return JSON.parse(raw) as DriveLink } catch { return null }
}
const saveLink = (repo: Repo, l: DriveLink | null) => repo.putKV(KEY, l ? JSON.stringify(l) : null)

export async function driveStatus(repo: Repo, cfg: Config): Promise<DriveStatus> {
  const l = await readLink(repo)
  return { available: !!cfg.googleClientId, connected: !!l, email: l?.email, folderUrl: l ? `https://drive.google.com/drive/folders/${l.folderId}` : undefined,
    lastName: l?.lastName, lastOkAt: l?.lastOkAt, lastError: l?.lastError, keepDays: cfg.driveKeepDays }
}

/* ---------- connecting ---------- */

/** a signed, short-lived note that says which owner started connecting (the session cookie is not sent back from Google) */
export function makeState(secret: string, staffId: string, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ s: staffId, e: now + STATE_MS, n: crypto.randomBytes(9).toString('base64url') })).toString('base64url')
  return body + '.' + crypto.createHmac('sha256', secret).update('gdrive:' + body).digest('base64url')
}
export function readState(secret: string, state: string, now = Date.now()): string | null {
  const [body, sig] = String(state).split('.'); if (!body || !sig) return null
  const want = Buffer.from(crypto.createHmac('sha256', secret).update('gdrive:' + body).digest('base64url')), got = Buffer.from(sig)
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null
  try { const j = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { s: string; e: number }; return j.e > now && typeof j.s === 'string' ? j.s : null } catch { return null }
}

export function authUrl(cfg: Config, redirectUri: string, state: string) {
  const q = new URLSearchParams({ client_id: cfg.googleClientId!, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state })
  return `${endpoints.auth}?${q}`
}

async function google(url: string, init: RequestInit & { what: string }): Promise<Response> {
  let r: Response
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(15e3) }) } catch (e) { throw new DriveError(`Could not reach Google (${init.what}): ${(e as Error).message}`) }
  if (!r.ok) {
    const t = await r.text().catch(() => '')
    let why = t.slice(0, 200); try { const j = JSON.parse(t); why = j.error_description || j.error?.message || j.error || why } catch { /* not JSON */ }
    const reconnect = r.status === 401 || /invalid_grant|unauthorized_client|invalid_client/.test(t)
    throw Object.assign(new DriveError(`Google refused ${init.what} (${r.status}): ${why}`, reconnect), { status: r.status })
  }
  return r
}
const json = async <T>(r: Response) => (await r.json()) as T

async function tokenCall(cfg: Config, params: Record<string, string>, what: string) {
  const body = new URLSearchParams({ client_id: cfg.googleClientId!, client_secret: cfg.googleClientSecret!, ...params })
  return json<{ access_token: string; refresh_token?: string; scope?: string }>(await google(endpoints.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, what }))
}

/** finishes connecting: swaps Google's one-time code for a lasting link, makes the backup folder, saves the link */
export async function connect(repo: Repo, cfg: Config, code: string, redirectUri: string): Promise<DriveLink> {
  if (!cfg.googleClientId) throw new DriveError('Google Drive is not set up on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)')
  const t = await tokenCall(cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, 'the sign-in')
  if (!t.refresh_token) throw new DriveError('Google did not give a lasting permission. Remove "Narayana" from your Google account\'s third-party access and connect again.')
  if (t.scope && !t.scope.split(' ').includes(SCOPE)) throw new DriveError('The Google Drive box was not ticked on Google\'s permission screen. Press Connect again and tick it.')
  const auth = { authorization: `Bearer ${t.access_token}` }
  let email: string | undefined
  try { email = (await json<{ user?: { emailAddress?: string } }>(await google(`${endpoints.api}/about?fields=user(emailAddress)`, { headers: auth, what: 'the account name' }))).user?.emailAddress } catch { /* only for display */ }
  const old = await readLink(repo)
  if (old && old.refreshToken !== t.refresh_token) await revoke(old.refreshToken)
  const folderId = await makeFolder(t.access_token)
  const link: DriveLink = { refreshToken: t.refresh_token, folderId, email, connectedAt: new Date().toISOString() }
  await saveLink(repo, link)
  return link
}

async function makeFolder(access: string) {
  const r = await google(`${endpoints.api}/files?fields=id`, { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }), what: 'making the backup folder' })
  return (await json<{ id: string }>(r)).id
}
async function revoke(refreshToken: string) {
  try { await fetch(endpoints.revoke, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(10e3) }) } catch { /* the link is forgotten here anyway */ }
}

export async function disconnect(repo: Repo) {
  const l = await readLink(repo); if (!l) return
  await revoke(l.refreshToken)
  await saveLink(repo, null)
}

/* ---------- copying ---------- */

/** copies the newest backup to Drive (unless already there or `force`), then deletes Drive backups older than DRIVE_KEEP_DAYS.
    Never throws: problems are saved on the link and shown on the Backup screen and in /api/health. */
export async function driveCopy(repo: Repo, cfg: Config, opts: { force?: boolean; now?: number } = {}): Promise<{ copied: string | null; deleted: number; error?: string } | null> {
  const link = await readLink(repo)
  if (!link || !cfg.googleClientId) return null
  const now = opts.now ?? Date.now()
  const latest = (await repo.listBackups())[0]
  if (!latest || (!opts.force && link.lastName === latest.name && !link.lastError)) return { copied: null, deleted: 0 }
  let copied: string | null = null, deleted = 0
  try {
    const gz = await repo.getBackup(latest.name); if (!gz) throw new DriveError('The backup to copy has gone from the database')
    const access = (await tokenCall(cfg, { grant_type: 'refresh_token', refresh_token: link.refreshToken }, 'the saved permission')).access_token
    const name = latest.name + '.gz'
    try { await upload(access, link.folderId, name, gz) }
    catch (e) {   // the folder was deleted or moved to the bin in Drive: make a new one and try once more
      if ((e as { status?: number }).status !== 404) throw e
      link.folderId = await makeFolder(access); await upload(access, link.folderId, name, gz)
    }
    copied = name
    deleted = await cleanUp(access, link.folderId, new Date(now - cfg.driveKeepDays * 86400e3).toISOString())
    Object.assign(link, { lastName: latest.name, lastOkAt: new Date(now).toISOString(), lastError: undefined, lastTryAt: new Date(now).toISOString() })
    await saveLink(repo, link)
    return { copied, deleted }
  } catch (e) {
    const err = e instanceof DriveError && e.reconnect ? 'Google Drive permission has expired or was removed. Press "Connect Google Drive" again.' : (e as Error).message
    console.error('Google Drive backup copy failed:', (e as Error).message)
    // re-read, so a fresh connect made meanwhile is not overwritten with the old link
    const cur = await readLink(repo)
    if (cur && cur.refreshToken === link.refreshToken) await saveLink(repo, { ...cur, folderId: link.folderId, lastError: err, lastTryAt: new Date(now).toISOString() })
    return { copied, deleted, error: err }
  }
}

async function upload(access: string, folderId: string, name: string, gz: Buffer) {
  const boundary = 'narayana' + crypto.randomBytes(8).toString('hex')
  const meta = JSON.stringify({ name, parents: [folderId], mimeType: 'application/gzip', description: 'Narayana CRM full backup. To restore: unzip (.gz) and use Backup → Restore from file.' })
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: application/gzip\r\n\r\n`),
    gz, Buffer.from(`\r\n--${boundary}--\r\n`)])
  await google(`${endpoints.upload}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': `multipart/related; boundary=${boundary}` }, body, what: 'the upload' })
}

/** deletes our backup files in the folder made before `before` (drive.file only ever lists files this app made) */
async function cleanUp(access: string, folderId: string, before: string) {
  const q = `'${folderId}' in parents and trashed = false and name contains 'narayana-backup-' and createdTime < '${before}'`
  const r = await json<{ files?: { id: string; name: string }[] }>(await google(`${endpoints.api}/files?${new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '200' })}`,
    { headers: { authorization: `Bearer ${access}` }, what: 'listing old backups' }))
  let n = 0
  for (const f of r.files ?? []) {
    if (!/^narayana-backup-.*\.json\.gz$/.test(f.name)) continue
    await google(`${endpoints.api}/files/${encodeURIComponent(f.id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${access}` }, what: 'deleting an old backup' }); n++
  }
  return n
}
