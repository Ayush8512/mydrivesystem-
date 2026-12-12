import { PORT } from './config.js';
import { createApp } from './app.js';

const app = await createApp();

app.listen(PORT, () => {
  console.log(`UniDrive Pool server listening on http://localhost:${PORT}`);
});
