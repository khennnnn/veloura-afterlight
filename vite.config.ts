import { defineConfig } from 'vite';
export default defineConfig({ base: process.env.VITE_BASE || './', server:{proxy:{'/ws':{target:'ws://localhost:8787',ws:true}}}, build:{target:'es2022',chunkSizeWarningLimit:1600} });
