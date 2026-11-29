import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (
    mode === 'production' &&
    (!env.VITE_API_BASE_URL || !env.VITE_API_BASE_URL.trim().startsWith('https://'))
  ) {
    throw new Error(
      'VITE_API_BASE_URL must be set to an https:// URL for production builds (see apps/admin/.env.example).',
    );
  }

  return {
    plugins: [react()],
    server: {
      port: 5174,
      host: true,
    },
  };
});
