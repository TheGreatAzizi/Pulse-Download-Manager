import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { AppProvider } from './state'
import { BrowserPromptWindow } from './components/BrowserDownloadPrompt'

const container = document.getElementById('root')
if (!container) throw new Error('Root element not found')

const promptWindow = window.location.hash === '#browser-prompt'

createRoot(container).render(
  promptWindow ? (
    <BrowserPromptWindow />
  ) : (
    <AppProvider>
      <App />
    </AppProvider>
  )
)
