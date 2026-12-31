// 桌面剪辑前端构建，按页面、轨道控件、剪辑助手和媒体核心分块。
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
        // 只归入明确匹配的模块，避免把共享依赖带回上层分块。
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes('/node_modules/')) return 'vendor';
          const smartEdit = id.split('/src/pages/smartEdit/')[1];
          if (id.includes('/src/lib/scopedMedia/') || smartEdit === 'hooks/useVisionTask.ts')
            return 'local-media-bridge';
          if (smartEdit) {
            if (smartEdit.startsWith('lib/editCursors/')) return 'edit-cursors';
            // 轨道控件依赖素材、片段属性和交互逻辑，后者也由工作台直接引用。
            if (
              /^components\/(EditorTimeline|SequenceLanes|SequencePanel|GraphicLayers|AdjustmentLayers)\//.test(
                smartEdit
              ) ||
              /^components\/(TimelineActions|TimelineContextMenu|TrackHeader|BeatCuts|SceneCuts)\//.test(
                smartEdit
              ) ||
              /^components\/(AudioMixer|AudioSync|VoiceSeparation|LoudnessMatch|Voiceover)\//.test(
                smartEdit
              ) ||
              /^lib\/(audioLinks|audioWorkbench|voiceSeparation|precisionTrim)\//.test(smartEdit)
            )
              return 'timeline-tracks';
            if (
              /^components\/(MultitrackProperties|EditPointMenu|CameraPalette|DeliveryControls\/data)\//.test(
                smartEdit
              ) ||
              /^components\/(MotionBinding|MotionAnalysis|SubjectCutout|AutoReframe|VisionProgress)\//.test(
                smartEdit
              ) ||
              /^components\/(MediaVisuals|MediaLibrary|SourceMonitor)\//.test(smartEdit) ||
              /^lib\/(visualAnalysis|subjectCutout|transitionPresets|clipCollections|clipOperations|clipSpeed)\//.test(
                smartEdit
              ) ||
              /^lib\/(contextTarget|timelineInteraction|timelineRows|localMediaImport|mediaImport)\//.test(
                smartEdit
              ) ||
              smartEdit === 'hooks/useMultitrack.ts'
            )
              return 'timeline';
            // 本机助手和 MCP 共用候选编辑与预览逻辑。
            if (
              /^components\/(LocalEditAssistant|EditorSettings|WorkflowCards|ToolConnectorPanel|McpSharing|WholeEdit)\//.test(
                smartEdit
              ) ||
              /^lib\/(editProposal|wholeEdit|mcpSelection|mcpLocalAccess)\//.test(smartEdit) ||
              /^hooks\/(useWholeEdit|useCandidatePreview|useHeadlessHandoff)\.ts$/.test(smartEdit)
            )
              return 'edit-assistant';
          }
          const page = id.match(/\/src\/pages\/([^/]+)/)?.[1];
          if (page) return 'page-' + page;
          if (id.includes('/packages/renderer/')) return 'renderer';
          if (id.includes('/packages/editor-core/')) return 'editor-core';
        },
      },
    },
  },
});
