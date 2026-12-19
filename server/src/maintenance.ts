/* Clean-up and the scheduled backup. Runs every 15 minutes on a shop PC / always-on server (index.ts),
   or once a day from the hosting platform's scheduler (/api/cron on Vercel). */
import type { Config } from './config'
import type { Engine } from './engine'
import type { Repo } from './repo'
import { driveCopy } from './gdrive'

/** `slackMs`: a backup counts as due this much early, so a daily scheduler that fires a few seconds short of 24 hours still makes one */
export async function maintenance(repo: Repo, engine: Engine, cfg: Config, slackMs = 0): Promise<{ backup: string | null; drive?: { copied: string | null; deleted: number; error?: string } | null }> {
  await repo.purge(Date.now())
  let backup: string | null = null
  if (cfg.backupHours > 0) {
    const last = (await repo.listBackups())[0]
    if (!last || Date.now() - Date.parse(last.at) >= cfg.backupHours * 3600e3 - slackMs) backup = (await engine.backup('scheduled')).name
  }
  // then a copy of the newest backup to Google Drive, when the owner has connected it (does nothing if already copied)
  const drive = await driveCopy(repo, cfg).catch(e => ({ copied: null, deleted: 0, error: String((e as Error).message) }))
  return { backup, drive }
}
