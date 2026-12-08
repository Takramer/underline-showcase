import React from 'react'
import ReactDOM from 'react-dom/client'
// The three typefaces ship with the app (no third-party font host).
import '@fontsource-variable/epilogue'
import '@fontsource-variable/literata'
import '@fontsource-variable/literata/wght-italic.css'
import '@fontsource-variable/spline-sans-mono'
import './styles/global.css'
import './styles/plates.css'
import './styles/brief.css'
import './styles/motion.css'
import App from './App.jsx'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
