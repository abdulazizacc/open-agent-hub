import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

if (existsSync('.env')) {
  try {
    process.loadEnvFile('.env')
  } catch (error) {
    console.error(
      `Could not read .env: ${error instanceof Error ? error.message : 'unknown error'}`,
    )
    process.exit(1)
  }
}

const destinationArg = process.argv[2]
if (!destinationArg) {
  console.error('Usage: npm run backup -- path/to/open-agent-hub-backup.sqlite')
  process.exit(1)
}

const sourcePath = process.env.HUB_DB_PATH?.trim() || './data/open-agent-hub.sqlite'
if (!existsSync(sourcePath)) {
  console.error(`Database file not found at ${sourcePath}.`)
  process.exit(1)
}

const destinationPath = resolve(destinationArg)
if (existsSync(destinationPath)) {
  console.error(`Backup destination already exists: ${destinationPath}`)
  process.exit(1)
}
mkdirSync(dirname(destinationPath), { recursive: true })

try {
  const db = new DatabaseSync(sourcePath)
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    const escapedPath = destinationPath.replace(/'/g, "''")
    db.exec(`VACUUM INTO '${escapedPath}'`)
  } finally {
    db.close()
  }
  console.log(`Backed up database to ${destinationPath}`)
} catch (error) {
  console.error(
    `Backup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
  )
  process.exit(1)
}
