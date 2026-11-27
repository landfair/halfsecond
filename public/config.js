// Where the game server runs. On Firebase Hosting the page and the server live on
// different hosts, so point at Cloud Run. Anywhere else (local development, or the
// Cloud Run URL itself) the server is the same host that served the page.
window.HALFSECOND_SERVER = /\.(web\.app|firebaseapp\.com)$/.test(location.hostname)
  ? 'https://halfsecond-114012069888.us-east1.run.app'
  : '';
