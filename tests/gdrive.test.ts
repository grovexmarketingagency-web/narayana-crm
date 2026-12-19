import http from 'node:http'
import zlib from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, counter } from './helpers'
import { endpoints, makeState, readState, driveCopy, readLink } from '../server/src/gdrive'
import { maintenance } from '../server/src/maintenance'
import { loadConfig } from '../server/src/config'

/* a fake Google: OAuth token endpoint + the few Drive calls the app makes */
type File = { id: string; name: string; parents: string[]; createdTime: string; size: number }
const fake = { files: [] as File[], folders: [] as string[], refreshOk: true, revoked: [] as string[], n: 0, lastUploadBytes: Buffer.alloc(0) }
let gs: http.Server
beforeAll(async () => {
  gs = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks), u = new URL(req.url!, 'http://g')
    const send = (s: number, j: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)) }
    if (u.pathname === '/token') {
      const p = new URLSearchParams(body.toString())
      if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'good' ? send(200, { access_token: 'A1', refresh_token: 'R1', scope: 'https://www.googleapis.com/auth/drive.file' }) : send(400, { error: 'invalid_grant' })
      return fake.refreshOk && p.get('refresh_token') === 'R1' ? send(200, { access_token: 'A2' }) : send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
    }
    if (u.pathname === '/revoke') { fake.revoked.push(new URLSearchParams(body.toString()).get('token')!); return send(200, {}) }
    if (!/^Bearer A[12]$/.test(String(req.headers.authorization))) return send(401, { error: { message: 'no auth' } })
    if (u.pathname === '/api/about') return send(200, { user: { emailAddress: 'shop@example.com' } })
    if (u.pathname === '/api/files' && req.method === 'POST') { const id = 'F' + ++fake.n; fake.folders.push(id); return send(200, { id }) }
    if (u.pathname === '/upload/files' && req.method === 'POST') {
      const text = body.toString('latin1'); const meta = JSON.parse(text.slice(text.indexOf('{'), text.indexOf('}\r\n') + 1))
      if (!fake.folders.includes(meta.parents[0])) return send(404, { error: { message: 'File not found' } })
      const start = body.indexOf('application/gzip\r\n\r\n') + 'application/gzip\r\n\r\n'.length
      fake.lastUploadBytes = body.subarray(start, body.lastIndexOf('\r\n--'))
      const f = { id: 'B' + ++fake.n, name: meta.name, parents: meta.parents, createdTime: new Date().toISOString(), size: fake.lastUploadBytes.length }
      fake.files.push(f); return send(200, { id: f.id })
    }
    if (u.pathname === '/api/files' && req.method === 'GET') {
      const q = u.searchParams.get('q')!; const folder = /'([^']+)' in parents/.exec(q)![1]; const before = /createdTime < '([^']+)'/.exec(q)![1]
      return send(200, { files: fake.files.filter(f => f.parents.includes(folder) && f.createdTime < before).map(f => ({ id: f.id, name: f.name })) })
    }
    if (u.pathname.startsWith('/api/files/') && req.method === 'DELETE') { fake.files = fake.files.filter(f => f.id !== u.pathname.slice(11)); res.writeHead(204); return res.end() }
    send(404, { error: { message: 'unknown ' + u.pathname } })
  })
  await new Promise<void>(ok => gs.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(gs.address() as AddressInfo).port}`
  Object.assign(endpoints, { auth: base + '/auth', token: base + '/token', revoke: base + '/revoke', api: base + '/api', upload: base + '/upload' })
})
afterAll(() => new Promise(ok => gs.close(ok)))

const ENV = { GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'sec' }

describe('Google Drive backup copy', () => {
  it('state notes are signed, bound to the owner and expire', () => {
    const s = makeState('k', 'owner1', 1000)
    expect(readState('k', s, 2000)).toBe('owner1')
    expect(readState('other', s, 2000)).toBeNull()
    expect(readState('k', s, 1000 + 16 * 60e3)).toBeNull()
    expect(readState('k', s.replace(/^./, 'x'), 2000)).toBeNull()
  })

  it('config: half-set Google keys never stop the server, they just leave Drive off', () => {
    expect(loadConfig({ GOOGLE_CLIENT_ID: 'x' } as NodeJS.ProcessEnv).googleClientId).toBeUndefined()
    expect(loadConfig({ ...ENV, PUBLIC_URL: 'https://shop.example.com/' } as NodeJS.ProcessEnv)).toMatchObject({ googleClientId: ENV.GOOGLE_CLIENT_ID, publicUrl: 'https://shop.example.com', driveKeepDays: 30 })
    expect(loadConfig({ PUBLIC_URL: 'not a url', DRIVE_KEEP_DAYS: 'abc' } as NodeJS.ProcessEnv)).toMatchObject({ publicUrl: undefined, driveKeepDays: 30 })
  })

  it('owner connects, first copy is uploaded, nightly run copies once and deletes old ones', async () => {
    const srv = await startServer({ env: ENV })
    try {
      const owner = counter(srv.url), cashier = counter(srv.url)
      const ownerId = srv.engine.state.staff.find(s => s.role === 'owner')!.id
      const cashierId = srv.engine.state.staff.find(s => s.role === 'cashier')!.id
      expect((await owner.login(ownerId, '1234')).status).toBe(200)
      expect((await cashier.login(cashierId, '1111')).status).toBe(200)

      expect((await cashier.call('/gdrive')).status).toBe(403)
      expect((await cashier.call('/gdrive/start', {})).status).toBe(403)
      const st = await owner.call('/gdrive')
      expect(st.body).toMatchObject({ available: true, connected: false, keepDays: 30 })
      expect(st.body.redirectUri).toBe(srv.url + '/api/gdrive/callback')

      const start = await owner.call('/gdrive/start', {})
      const auth = new URL(start.body.url)
      expect(auth.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file')
      expect(auth.searchParams.get('access_type')).toBe('offline')
      const state = auth.searchParams.get('state')!

      // a forged / missing state is refused before anything is saved
      let r = await fetch(srv.url + '/api/gdrive/callback?code=good&state=bad', { redirect: 'manual' })
      expect(r.headers.get('location')).toBe('/?drive=expired#/backup')
      // a cashier's signed state is refused too
      r = await fetch(srv.url + `/api/gdrive/callback?code=good&state=${encodeURIComponent(makeState(srv.engine.head.secret, cashierId))}`, { redirect: 'manual' })
      expect(r.headers.get('location')).toBe('/?drive=expired#/backup')
      r = await fetch(srv.url + `/api/gdrive/callback?error=access_denied&state=${encodeURIComponent(state)}`, { redirect: 'manual' })
      expect(r.headers.get('location')).toBe('/?drive=cancelled#/backup')
      expect(await readLink(srv.repo)).toBeNull()

      r = await fetch(srv.url + `/api/gdrive/callback?code=good&state=${encodeURIComponent(state)}`, { redirect: 'manual' })
      expect(r.status).toBe(302); expect(r.headers.get('location')).toBe('/?drive=connected#/backup')
      const link = (await readLink(srv.repo))!
      expect(link).toMatchObject({ refreshToken: 'R1', email: 'shop@example.com' })
      expect(fake.files).toHaveLength(1)                     // first copy right after connecting (a backup is made if none exists)
      expect(JSON.parse(zlib.gunzipSync(fake.lastUploadBytes).toString()).shop.name).toBeTruthy()   // a real, restorable backup

      // health and status never show the secret
      const h = await fetch(srv.url + '/api/health').then(x => x.json())
      expect(h.driveBackup).toBe('ok')
      const s2 = await owner.call('/gdrive')
      expect(JSON.stringify(s2.body)).not.toContain('R1')
      expect(s2.body).toMatchObject({ connected: true, email: 'shop@example.com' })

      // nothing new: the nightly run does not upload the same backup twice
      const cfg = loadConfig({ NODE_ENV: 'test', DIST_DIR: '/nonexistent', ...ENV } as NodeJS.ProcessEnv)
      expect((await driveCopy(srv.repo, cfg))?.copied).toBeNull()

      // a 40-day-old file in the folder is removed when the next backup is copied
      fake.files.push({ id: 'OLD', name: 'narayana-backup-2020-01-01-00-00-00-v1.json.gz', parents: [link.folderId], createdTime: '2020-01-01T00:00:00.000Z', size: 1 })
      fake.files.push({ id: 'KEEP', name: 'something-else.txt', parents: [link.folderId], createdTime: '2020-01-01T00:00:00.000Z', size: 1 })
      await new Promise(ok => setTimeout(ok, 1100))     // backup names are per second
      const run = await maintenance(srv.repo, srv.engine, { ...cfg, backupHours: 1 }, 3600e3)
      expect(run.backup).toBeTruthy(); expect(run.drive).toMatchObject({ deleted: 1 }); expect(run.drive?.copied).toMatch(/\.json\.gz$/)
      expect(fake.files.map(f => f.id)).not.toContain('OLD'); expect(fake.files.map(f => f.id)).toContain('KEEP')

      // folder deleted in Drive: a new one is made and the copy still lands
      fake.folders = []
      const again = await owner.call('/gdrive/copy', {})
      expect(again.status).toBe(200)
      expect((await readLink(srv.repo))!.folderId).not.toBe(link.folderId)

      // permission removed in Google: the failure is saved and shown, billing is untouched
      fake.refreshOk = false
      const bad = await owner.call('/gdrive/copy', {})
      expect(bad.status).toBe(502); expect(bad.body.error).toMatch(/Connect Google Drive/)
      expect((await fetch(srv.url + '/api/health').then(x => x.json())).driveBackup).toBe('failing')
      fake.refreshOk = true

      const off = await owner.call('/gdrive/disconnect', {})
      expect(off.body.connected).toBe(false); expect(fake.revoked).toContain('R1')
      expect((await fetch(srv.url + '/api/health').then(x => x.json())).driveBackup).toBe('off')
    } finally { await srv.close() }
  })

  it('without Google keys the screen says so and connecting is refused', async () => {
    const srv = await startServer()
    try {
      const owner = counter(srv.url)
      await owner.login(srv.engine.state.staff.find(s => s.role === 'owner')!.id, '1234')
      expect((await owner.call('/gdrive')).body).toMatchObject({ available: false, connected: false })
      expect((await owner.call('/gdrive/start', {})).status).toBe(400)
    } finally { await srv.close() }
  })
})
