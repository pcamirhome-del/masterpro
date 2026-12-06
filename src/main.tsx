import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Silent autoUpdate registration (no forced page reload)
registerSW({
  immediate: true,
});

createRoot(document.getElementById('root')!).render(<App />);
