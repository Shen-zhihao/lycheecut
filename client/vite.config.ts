// 桌面剪辑前端构建，独立缓存各页面、时间线、光标动画与媒体核心。
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': new URL('./src', import.meta.url).href } },
  clearScreen: false,
  optimizeDeps: { entries: ['index.html'] },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/build/**'] },
  },
  build: {
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/')) return 'vendor';
          if (id.includes('/src/pages/smartEdit/lib/editCursors/')) return 'edit-cursors';
          const timeline = id.split('/src/pages/smartEdit/')[1];
          if (
            timeline &&
            (/^components\/(EditorTimeline|SequenceLanes|SequencePanel|GraphicLayers|MotionBinding|MotionAnalysis|SubjectCutout|AutoReframe|VisionProgress|CameraPalette|SourceMonitor|DeliveryControls\/data|AudioMixer|AudioSync|VoiceSeparation|LoudnessMatch|AdjustmentLayers|TimelineActions|TimelineContextMenu|TrackHeader|EditPointMenu|BeatCuts|SceneCuts|Voiceover|MediaVisuals|MediaLibrary|MultitrackProperties)\//.test(
              timeline
            ) ||
              /^lib\/(visualAnalysis|subjectCutout|transitionPresets|audioLinks|audioWorkbench|voiceSeparation|clipCollections|clipOperations|clipSpeed|precisionTrim|contextTarget|timelineInteraction|timelineRows|localMediaImport|mediaImport)\//.test(
                timeline
              ) ||
              timeline === 'hooks/useMultitrack.ts')
          )
            return 'timeline';
          const page = id.match(/\/src\/pages\/([^/]+)/)?.[1];
          if (page) return 'page-' + page;
          if (id.includes('/packages/renderer/')) return 'renderer';
          if (id.includes('/packages/editor-core/')) return 'editor-core';
        },
      },
    },
  },
});
