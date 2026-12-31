import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles/index.css'
import './styles/app.css'
import { KnowledgeGraphPage } from './KnowledgeGraphPage'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <KnowledgeGraphPage />
  </StrictMode>,
)
