import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename } from 'node:path'
import { defaultAgentPaths, loadModelOptions, parseAgentConfig } from '../../tui/src/agent-config.js'

function revision(content: string) {
  return '"' + createHash('sha256').update(content).digest('hex') + '"'
}

// Mounted before Vite's host and CORS checks. Cards can contain private MCP settings
// and executable commands, so only accept requests from the local webview.
function isLocal(req: IncomingMessage) {
  const { host, origin } = req.headers
  return ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && host && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    && (!origin || origin === 'http://' + host)
    && req.headers['x-meri-code'] === 'webview'
}

export function agentApi(directory?: string) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    function send(status: number, data: unknown) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }

    if (!isLocal(req)) return send(403, { error: 'Local webview access only.' })
    if (req.method !== 'GET' && req.method !== 'PUT') return send(405, { error: 'Method not allowed.' })

    try {
      const path = req.url?.split('?')[0] ?? '/'
      if (req.method === 'GET' && path === '/') {
        const files = defaultAgentPaths(directory).map(file => basename(file))
        let models: string[] = []
        try {
          models = loadModelOptions().map(m => `${m.provider}/${m.name}`)
        } catch { /* Custom model IDs still work without models.json. */ }
        return send(200, { files, models })
      }

      let content = ''
      if (req.method === 'PUT') {
        req.setEncoding('utf8')
        for await (const chunk of req) {
          content += chunk
          if (content.length > 1024 * 1024) return send(413, { error: 'Agent file is too large.' })
        }
      }

      // Resolve only exact matches from the CLI's regular-file list, never a user-supplied path.
      const file = defaultAgentPaths(directory).find(f => path === '/' + encodeURIComponent(basename(f)))
      if (!file) return send(404, { error: 'Agent file not found. Refresh the agent list.' })
      const current = readFileSync(file, 'utf8')
      if (req.method === 'GET') return send(200, { content: current, revision: revision(current) })

      if (req.headers['if-match'] !== revision(current)) {
        return send(409, { error: 'This file changed on disk. Copy any edits you want to keep, then reload the file.' })
      }
      try {
        parseAgentConfig(JSON.parse(content), file)
      } catch (error) {
        return send(400, { error: error instanceof Error ? error.message : 'Invalid agent configuration.' })
      }

      // Write the original JSON, preserving placeholders, relative paths and omitted defaults.
      const temp = `${file}.${randomUUID()}.tmp`
      try {
        writeFileSync(temp, content, { flag: 'wx', mode: statSync(file).mode })
        renameSync(temp, file)
      } finally {
        rmSync(temp, { force: true })
      }
      send(200, { revision: revision(content) })
    } catch (error) {
      console.error('Agent file error:', error)
      send(500, { error: 'Cannot access agent files. Check the terminal for details.' })
    }
  }
}
