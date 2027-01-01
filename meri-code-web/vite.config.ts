import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { agentApi } from './server/agent-api.ts'

// `meri-code --webview` sets OTTO_REPO to the folder it was launched in; the page opens that repository's graph.
const repo = process.env.OTTO_REPO || process.cwd()
const kgUrl = process.env.KG_URL || 'http://localhost:8100'

export default defineConfig({
  plugins: [react(), {
    name: 'meri-code-agents',
    configureServer(server) {
      server.middlewares.use('/api/agents', agentApi())
    },
  }],
  define: { __OTTO_REPO__: JSON.stringify(repo), __KG_URL__: JSON.stringify(kgUrl) },
  // The page calls /kg/graphs/...; the knowledge-graph server serves them at /graphs/...
  // Away from otto-frontend's 5173, so both can run at once.
  server: { port: 5180, proxy: { '/kg': { target: kgUrl, rewrite: path => path.replace(/^\/kg/, '') } } },
})
