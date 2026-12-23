import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';
import { registerSW } from 'virtual:pwa-register';
import { applyManifestForRoute } from './utils/seo';

// Switch PWA manifest immediately before browser evaluates installability
applyManifestForRoute(window.location.pathname);

// Register PWA service worker with auto-update capability
registerSW({
  immediate: true,
  onNeedRefresh() {
    console.info('A new version of Meyourm is available.');
  },
  onOfflineReady() {
    console.info('Meyourm is ready to work offline.');
  }
});

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
