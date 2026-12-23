import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // nodeIP:nodePort of the otto-backend Service, from the shell or the repo-root .env
  const env = loadEnv(mode, '../..', '')
  return {
    plugins: [react()],
    // The browser has no process: Vite replaces this expression with the value at build time
    define: { 'process.env.OTTO_NODE_ADDR': JSON.stringify(env.OTTO_NODE_ADDR || 'localhost:4000') },
  }
})
