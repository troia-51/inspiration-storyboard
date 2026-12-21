import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import '@fontsource/shantell-sans/400.css';
import '@fontsource/shantell-sans/500.css';
import '@fontsource/shantell-sans/600.css';
import '@fontsource/shantell-sans/700.css';
import '@fontsource/shantell-sans/500-italic.css';
import '@fontsource/shantell-sans/600-italic.css';
import '@fontsource/shantell-sans/700-italic.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-mono/700.css';
import './styles/app.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
