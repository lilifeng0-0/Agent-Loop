// Server launcher script
process.env.PORT = process.env.PORT || '3000';
async function start() {
  try {
    await import('./src/server/index.ts');
  } catch(e) {
    console.error('Server startup error:', e);
    process.exit(1);
  }
}
start();