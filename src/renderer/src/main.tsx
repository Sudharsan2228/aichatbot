import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import DesktopPet from './characters/DesktopPet'
import MiniChat from './characters/MiniChat'
import './styles.css'

const view = new URLSearchParams(window.location.search).get('window')
const root = ReactDOM.createRoot(document.getElementById('root')!)

if (view === 'pet') root.render(<DesktopPet />)
else if (view === 'mini-chat') root.render(<MiniChat />)
else root.render(<App />)
