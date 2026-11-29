/**
 * Host-side recursive file watcher for `.phytory/` truth directories.
 *
 * Bypasses `dsh`'s native `fs-local.watch` (`depth: 0`) restriction by recursively
 * attaching watchers across all nested `.phytory/` subdirectories while strictly
 * ignoring `.phytory/runtime/**`.
 */
import { existsSync, watch } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

function isIgnoredSegment(name) {
  return name === 'runtime' || name === '.git' || name.startsWith('.')
}

function isRuntimeRelativePath(rel) {
  if (!rel) return false
  const posix = rel.split(sep).join('/')
  return posix === 'runtime' || posix.startsWith('runtime/')
}

export function createPhytoryRecursiveWatcher(workspaceRoot, onChange, { debounceMs = 80 } = {}) {
  const phytoryRoot = join(workspaceRoot, '.phytory')
  const watchers = new Map()
  let closed = false
  let timer = null
  let syncing = false
  let pendingTrigger = false

  const scheduleNotify = () => {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (closed) return
      void syncWatchers().finally(() => {
        if (!closed) {
          try { onChange() } catch { /* listener owns errors */ }
        }
      })
    }, debounceMs)
  }

  const collectDirs = async (dirPath, out) => {
    if (closed || !existsSync(dirPath)) return
    out.add(dirPath)
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (dirPath === phytoryRoot && entry.name === 'runtime') continue
      if (isIgnoredSegment(entry.name)) continue
      await collectDirs(join(dirPath, entry.name), out)
    }
  }

  const syncWatchers = async () => {
    if (closed) return
    if (syncing) {
      pendingTrigger = true
      return
    }
    syncing = true
    try {
      const targetDirs = new Set()
      if (existsSync(phytoryRoot)) {
        await collectDirs(phytoryRoot, targetDirs)
      }

      // Close watchers for removed directories
      for (const [dirPath, watcher] of watchers.entries()) {
        if (!targetDirs.has(dirPath)) {
          try { watcher.close() } catch { /* ignore */ }
          watchers.delete(dirPath)
        }
      }

      // Attach watchers for new directories
      for (const dirPath of targetDirs) {
        if (watchers.has(dirPath) || closed) continue
        try {
          const watcher = watch(dirPath, (_eventType, filename) => {
            if (closed) return
            const name = typeof filename === 'string' ? filename : ''
            if (dirPath === phytoryRoot && name === 'runtime') return
            if (name.startsWith('.') && name !== '.gitignore') return
            const relFromPhytory = name
              ? relative(phytoryRoot, join(dirPath, name))
              : relative(phytoryRoot, dirPath)
            if (isRuntimeRelativePath(relFromPhytory)) return
            scheduleNotify()
          })
          watcher.on('error', () => {
            try { watcher.close() } catch { /* ignore */ }
            watchers.delete(dirPath)
          })
          watchers.set(dirPath, watcher)
        } catch {
          // Directory may vanish concurrently; next sync reconciles.
        }
      }
    } finally {
      syncing = false
      if (pendingTrigger && !closed) {
        pendingTrigger = false
        void syncWatchers()
      }
    }
  }

  // Initial recursive attachment (synchronously kicked off; returns ready promise too)
  const ready = syncWatchers()

  return {
    ready,
    refreshDirs: syncWatchers,
    watchedCount: () => watchers.size,
    close() {
      if (closed) return
      closed = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      for (const watcher of watchers.values()) {
        try { watcher.close() } catch { /* ignore */ }
      }
      watchers.clear()
    },
  }
}
