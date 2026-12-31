// 在构建后的独立前端复现四项编辑回归，原生 IPC、媒体就绪和模型回复仅在本进程模拟。
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const renderer = createRequire(resolve(dirname(dirname(dist)), 'packages/renderer/package.json'));
const { movieQuality } = renderer('./movieQuality.cjs');
const { qualitySignals } = renderer('./qualitySignals.cjs');
const origin = 'https://lycheecut.invalid';
function installBridge({
  simulateMcp,
  music,
  offlineMusic,
  macMode,
  limited,
  newAgents,
  range,
  automation,
  sourceMonitor,
  subjectFrames,
  multicam,
  compound,
}) {
  if (macMode) Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  const account = '1'.repeat(64);
  const handoff = { operationId: crypto.randomUUID(), id: crypto.randomUUID(), revision: 'a'.repeat(64) };
  let pendingHandoff = macMode === 'handoff';
  window.handoffLog = [];
  window.grantLog = [];
  window.agentRequests = [];
  const componentList = ['chromium', 'mono', 'emoji'].map((id) => ({
    id,
    version: '1.2.3',
    bytes: 205522835,
    downloadBytes: 99275008,
    state: 'missing',
  }));
  for (const [id, bytes] of [
    ['whisper-small', 190085487],
    ['whisper-medium', 539212467],
  ]) {
    componentList.push({
      id,
      version: 'Q5',
      bytes,
      downloadBytes: bytes,
      state: 'missing',
      selected: id === 'whisper-small',
    });
  }
  const models = [];
  const usage = [];
  const measured = (probe, model) => ({
    timestamp: Math.floor(Date.now() / 1000),
    providerId: 'quick-deepseek',
    model,
    probe,
    succeeded: true,
    input: 100,
    output: 20,
    total: 120,
    cached: 5,
    estimated: probe,
    currency: probe ? 'CNY' : 'USD',
    cost: probe ? 0.0004 : 0,
  });
  window.settingsChanges = [];
  const clients = [
    { id: 'codex', state: 'available' },
    { id: 'cursor', state: 'available' },
    { id: 'claude', state: 'conflict' },
    { id: 'gemini', state: 'missing' },
    { id: 'vscode', state: 'missing' },
  ];
  for (const client of clients) client.managed = false;
  let automatic = newAgents ? null : false;
  let grant = {
    agentEnabled: false,
    generation: null,
    command: '/Applications/LycheeCut.app/Contents/MacOS/lycheecut',
    enabled: false,
    edit: false,
    processing: false,
    import: false,
    script: false,
    desktop: false,
    output: false,
    preview: false,
    directories: null,
  };

  if (simulateMcp) Object.defineProperty(navigator, 'platform', { value: 'Win32' });
  let snapshot, receiver;
  const replies = new Map();
  window.mcpCall = (name, args = {}) =>
    new Promise((resolve, reject) => {
      if (!receiver || !snapshot) {
        reject(Error('MCP 未绑定'));
        return;
      }
      const callId = crypto.randomUUID();
      replies.set(callId, resolve);
      receiver({
        payload: {
          callId,
          sessionId: window.lastBinding?.sessionId,
          snapshotId: snapshot,
          request: {
            name,
            arguments: name === 'get_operation_receipt' ? args : { ...args, snapshotId: snapshot },
          },
        },
      });
    });
  const assets = {
    asset_test: {
      asset_id: sourceMonitor ? 'c'.repeat(64) + '.mp4' : 'sample',
      name: '片头.mp4',
      kind: 'video',
      has_audio: true,
      duration: 10,
      path: '/fixture/video.mp4',
    },
  };
  if (multicam) {
    assets.asset_second = {
      ...assets.asset_test,
      asset_id: 'b'.repeat(64) + '.mp4',
      name: '侧机位.mp4',
      path: '/fixture/side.mp4',
    };
  }
  const timeline = {
    version: 1,
    fps: 30,
    ...range,
    width: 1080,
    height: 1440,
    tracks: [
      { id: 'v1', kind: 'video', name: '视频 1', hidden: false, muted: false },
      { id: 'a1', kind: 'audio', name: '音频 1', hidden: false, muted: false },
    ],
    clips: [
      {
        id: 'clip01',
        asset: 'asset_test',
        track: 'v1',
        start: 0,
        in: 0,
        duration: 300,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      },
    ],
    transcriptSource: JSON.stringify([['sample', 0, 0, 300]]),
  };
  if (subjectFrames) {
    timeline.clips[0].duration = subjectFrames;
    timeline.width = 854;
    timeline.height = 480;
  }
  if (compound) {
    const clip = { ...timeline.clips[0], duration: 150, compoundId: 'angleGroup', compoundName: '开场' };
    timeline.clips = [clip, { ...clip, id: 'clip02', in: 150, start: 150 }];
  }
  if (music) {
    assets.asset_music = {
      asset_id: 'mock-audio',
      name: '配乐.wav',
      kind: 'audio',
      duration: 10,
      has_audio: true,
      path: '/fixture/music.wav',
      ...(offlineMusic && { missing: true, path: '' }),
    };
    assets.asset_spare = {
      ...assets.asset_test,
      asset_id: 'spare-video',
      name: '镜头二.mp4',
      path: '/fixture/spare.mp4',
    };
    timeline.clips.push(
      ...[0, 120].map((start, i) => ({
        id: 'music' + i,
        asset: 'asset_music',
        track: 'a1',
        start,
        in: start,
        duration: 60,
        fade_in: 0,
        fade_out: 0,
        volume_db: 0,
      }))
    );
  }
  let draft = {
    timeline_active: true,
    timeline,
    editing: {
      automation,
      captions: [
        { id: 'first', start: 1, end: 3, text: '这是开头' },
        { id: 'second', start: 3, end: 6, text: '第二句' },
      ],
    },
    name: '测试工程',
    template_chosen: false,
    subtitles: true,
    transcript: '',
    profile: 'balanced',
    params_text: '{}',
  };
  let revision = 1,
    render,
    task = 0;
  if (subjectFrames) draft.editing.captions = [];
  window.savedDraft = () => structuredClone(draft);
  window.handled = [];
  window.audioCalls = [];
  window.mediaCalls = [];
  const audioTasks = new Map();
  const reviews = new Map();
  window.framingJobs = [];
  window.framingCancels = [];
  window.__TAURI__ = {
    window: { getCurrentWindow: () => ({}) },
    event: {
      listen: async (name, cb) => {
        if (name.startsWith('review-timeline-') || name.startsWith('visual-analysis-')) {
          reviews.set(name, cb);
          return () => reviews.delete(name);
        }
        if (name === 'whisper-download-progress') {
          window.speechProgress = cb;
          return () => {
            window.speechProgress = undefined;
          };
        }
        if (name === 'render-event') render = cb;
        if (name === 'desktop-project-request') {
          window.wakeHandoff = () => {
            pendingHandoff = true;
            cb({ payload: {} });
          };
          return () => {
            window.wakeHandoff = undefined;
          };
        }
        if (name === 'mcp-windows-command') {
          receiver = cb;
          return () => {
            if (receiver === cb) receiver = undefined;
          };
        }
        return () => {};
      },
    },
    core: {
      convertFileSrc: (path, protocol) =>
        'https://' + protocol + (subjectFrames ? '.localhost/' : '.invalid/') + path,
      invoke: async (name, args) => {
        window.handled.push(name);
        if (name === 'segment_subject' && subjectFrames) {
          const { width, height, workspaceId, mode, region, rgba } = args.request;
          if (
            workspaceId !== 'c0dd69ef-88b5-4e0e-8caa-31fd2d87e8fc' ||
            args.request.path ||
            atob(rgba).length !== width * height * 4
          )
            throw Error('主体分析测试范围无效');
          const frame = (window.subjectCalls ??= []).push({ mode, region }) - 1;
          if (window.deferSubject)
            await new Promise((resolve) => {
              window.continueSubject = resolve;
            });
          const alpha = new Uint8Array(width * height);
          const left = window.unstableSubject && frame === 2 ? 106 : 44;
          for (let y = 32; y < 108; y++) alpha.fill(255, y * width + left, y * width + left + 110);
          let raw = '';
          for (let index = 0; index < alpha.length; index += 8192)
            raw += String.fromCharCode(...alpha.subarray(index, index + 8192));
          return { width, height, alpha: btoa(raw) };
        }
        const saved = {
          id: 'sample-project',
          revision: 'r' + revision,
          name: draft.name,
          updated_at: 12345,
          speech_incomplete: false,
        };
        switch (name) {
          case 'desktop_handoff':
            window.handoffLog.push(args.action);
            if (args.action === 'startup') return macMode === 'handoff' ? account : null;
            if (args.action === 'claim') {
              if (!pendingHandoff) return null;
              pendingHandoff = false;
              return handoff;
            }
            return args.operationId === handoff.operationId;
          case 'load_login_session':
            if (macMode !== 'handoff') throw Error('访客不应读取登录凭据');
            return {
              base: 'https://dev.likeai.video/likeai-talk-api',
              token: 'mock',
              expires_at: new Date(Date.now() + 600000).toISOString(),
            };
          case 'activate_workspace':
            return args.token
              ? { id: 'test', owner: account, userId: 'fixture' }
              : {
                  id: sourceMonitor ? 'c0dd69ef-88b5-4e0e-8caa-31fd2d87e8fc' : 'test',
                  owner: 'fixture',
                  userId: null,
                };
          case 'headless_access':
            window.grantLog.push(structuredClone(args));
            if ('agentEnabled' in args) {
              if (!grant.enabled || args.expectedGeneration !== grant.generation)
                throw Error('grant_changed');
              grant = { ...grant, generation: crypto.randomUUID(), agentEnabled: args.agentEnabled };
              return args.agentEnabled
                ? { ...grant, agentToken: crypto.randomUUID() }
                : structuredClone(grant);
            }
            if ('enabled' in args) {
              grant = {
                ...grant,
                generation: args.enabled ? crypto.randomUUID() : null,
                agentEnabled: false,
                enabled: args.enabled,
                edit: args.edit ?? false,
                directories: args.enabled
                  ? { source: { status: 'not_granted' }, output: { status: 'not_granted' } }
                  : null,
              };
            }
            return structuredClone(grant);
          case 'storage_info':
            return {};
          case 'agent_connections': {
            const { request } = args;
            window.agentRequests.push(structuredClone(request));
            if (request.action === 'automatic') {
              automatic = request.enabled;
              if (automatic)
                for (const client of clients) {
                  if (client.state === 'available') {
                    client.state = 'registered';
                    client.managed = true;
                  }
                }
            }
            if (request.action === 'connect') {
              automatic = request.automatic;
              for (const client of clients) {
                if (!request.clients.includes(client.id)) continue;
                client.state = 'connected';
                client.managed = true;
                client.scope = structuredClone(request.scope);
                if (request.scope.mode === 'local') {
                  client.localRoot = '/Synthetic/Local/' + client.id;
                  client.scope.expires = Math.floor(Date.now() / 1000) + 28800;
                  client.scope.permissions = Object.keys(request.scope)
                    .filter((name) => request.scope[name] === true)
                    .map((name) => (name === 'output' ? '--export' : '--' + name));
                }
              }
            }
            if (request.action === 'disconnect') {
              for (const client of clients) {
                if (request.clients.includes(client.id)) {
                  client.state = 'available';
                  client.managed = false;
                  delete client.scope;
                }
              }
            }
            return structuredClone({
              clients,
              automatic,
              enabled: true,
              skills: 'absent',
              preferences: { mcp_edit: true, mcp_script: true, mcp_history: true },
            });
          }
          case 'mcp_config':
            return {
              command: '/Applications/LycheeCut.app/Contents/MacOS/lycheecut',
              args: ['--stdio', '--pair'],
              serverName: 'lycheecut',
            };
          case 'get_install_preferences':
            return {
              mcp_enabled: simulateMcp,
              mcp_edit: simulateMcp && limited !== 'read',
              mcp_script: simulateMcp && !limited,
              mcp_history: false,
            };
          case 'bind_mcp_windows':
            window.lastBinding = structuredClone(args);
            snapshot = args.snapshotId;
            return;
          case 'unbind_mcp_windows':
            return;
          case 'reply_mcp_windows':
            replies.get(args.callId)?.(args.result);
            replies.delete(args.callId);
            return;
          case 'import_library_media_files':
            return [
              {
                asset_id: 'mock-import',
                name: '测试空镜.mp4',
                kind: 'video',
                has_audio: false,
                duration: 2,
                path: '/fixture/import.mp4',
              },
            ];
          case 'export_editor_archive':
            window.lastArchive = args;
            return window.cancelArchive ? null : { name: draft.name, assets: 1, bytes: 2048 };
          case 'import_editor_archive':
            if (window.cancelArchive) return null;
            if (window.damagedArchive) return { name: '不完整', assets: 1, bytes: -1 };
            window.importedArchive = {
              name: '归档样片',
              assets: 1,
              bytes: 2048,
              project_id: crypto.randomUUID(),
              revision: 'f'.repeat(64),
            };
            return window.importedArchive;
          case 'list_editor_projects':
            return { items: [saved], unavailable_roots: 0, unreadable_files: 0 };
          case 'open_editor_project':
            return {
              ...saved,
              ...(macMode === 'handoff' ? { id: handoff.id, revision: handoff.revision } : {}),
              assets,
              draft: structuredClone(draft),
              ...(window.importedArchive && args.id === window.importedArchive.project_id
                ? {
                    id: args.id,
                    revision: window.importedArchive.revision,
                    draft: { ...structuredClone(draft), name: window.importedArchive.name },
                  }
                : {}),
              missing_slots: offlineMusic ? ['asset_music'] : [],
            };
          case 'save_editor_project':
            draft = structuredClone(args.draft);
            return { ...saved, revision: 'r' + ++revision };
          case 'manage_render_components': {
            const item = componentList.find((item) => item.id === args.id);
            if (item) {
              window.settingsChanges.push(args.action);
              if (args.action === 'select') {
                for (const row of componentList)
                  if (row.id.startsWith('whisper-')) row.selected = row.id === item.id;
              } else {
                if (args.action === 'install' && item.id.startsWith('whisper-')) {
                  window.speechProgress?.({ payload: { id: item.id, percent: 42 } });
                  if (window.holdModel)
                    await new Promise((resolve) => {
                      window.finishModel = resolve;
                    });
                }
                item.state = args.action === 'install' ? 'ready' : 'missing';
              }
            }
            return structuredClone(componentList);
          }
          case 'list_llm_models':
            if (args.apiKey === 'bad-fixture') throw Error('密钥未通过验证，请核对服务商和密钥。');
            if (window.modelListFailure) throw Error('暂时无法读取模型列表。');
            return ['deepseek-v4-pro', 'deepseek-flash'];
          case 'test_llm_provider': {
            const row = measured(true, args.model);
            usage.unshift(row);
            return { ok: true, usage: row, usageSaved: true };
          }
          case 'get_llm_usage':
            return structuredClone(usage);
          case 'save_llm_provider': {
            const { api_key, ...data } = args.input;
            window.settingsChanges.push({
              model: data.model,
              default: args.makeDefault,
              hasKey: Boolean(api_key),
            });
            const idx = models.findIndex((item) => item.id === data.id);
            const result = { ...data, has_api_key: Boolean(api_key) || Boolean(models[idx]?.has_api_key) };
            if (idx >= 0) models.splice(idx, 1);
            models.unshift(result);
            return result;
          }
          case 'list_llm_providers':
            return [
              ...models,
              {
                id: 'demo',
                name: 'mock',
                enabled: true,
                model: 'mock',
                base_url: '',
                provider_type: 'openai',
                has_api_key: false,
              },
            ];
          case 'complete_llm_edit': {
            if (args.input.messages[0].content.includes('只返回 JSON，根字段')) {
              window.storyMessages = args.input.messages;
              const contextId = args.input.messages[0].content.match(/[0-9a-f-]{36}/u)?.[0];
              return {
                content: JSON.stringify({
                  contextId,
                  options: { mode: 'finish', look: 'cool', title: '远山' },
                }),
              };
            }
            if (args.input.provider_id === 'quick-deepseek') {
              const row = measured(false, args.input.expected_model);
              usage.unshift(row);
              return { usage: row, usageSaved: true, content: 'invalid edit proposal' };
            }
            const context = JSON.parse(args.input.messages[0].content.split('时间线上下文：').at(-1));
            window.lastSelection = context;
            if (music && context.clips.length === 1 && context.captions.length === 0)
              return {
                content: JSON.stringify({
                  kind: 'timeline',
                  contextId: context.id,
                  changes: [{ type: 'volume', clipId: context.clips[0].id, volumeDb: -4 }],
                }),
              };
            return {
              content: JSON.stringify({
                kind: 'timeline',
                contextId: context.id,
                changes: [
                  { type: 'volume', clipId: 'c1', volumeDb: -3 },
                  { type: 'caption', captionId: 's2', text: '新的第二句' },
                ],
              }),
            };
          }
          case 'list_export_queue':
            return structuredClone((window.queueData ??= { items: [], paused: false, parallelism: 2 }));
          case 'enqueue_exports': {
            const rows = (window.queueData ??= { items: [], paused: false, parallelism: 2 });
            (window.queueCalls ??= []).push(structuredClone(args));
            if (window.cancelQueueFolder) return null;
            rows.items.push(
              ...args.request.items.map(({ label }, index) => ({
                id: crypto.randomUUID(),
                batchId: args.request.requestId,
                label,
                projectName: args.request.projectName,
                fileName: '视频' + index + '.mp4',
                createdAt: Date.now(),
                retryable: false,
                status: index < 2 ? 'running' : 'queued',
                stage: 'segment-render',
                percent: 25,
              }))
            );
            return structuredClone(rows);
          }
          case 'control_export_queue': {
            (window.queueActions ??= []).push(structuredClone(args));
            const rows = window.queueData;
            const row = rows.items.find((item) => item.id === args.id);
            switch (args.action) {
              case 'pauseAll':
                rows.paused = true;
                break;
              case 'resumeAll':
                rows.paused = false;
                break;
              case 'pause':
                row.status = 'paused';
                break;
              case 'resume':
                row.status = 'queued';
                break;
              case 'cancel':
                row.status = 'cancelled';
                row.finishedAt = Date.now();
                break;
              case 'serial':
                rows.parallelism = 1;
                break;
              case 'parallel':
                rows.parallelism = 2;
                break;
              case 'clear':
                rows.items = rows.items.filter((item) =>
                  ['running', 'queued', 'paused'].includes(item.status)
                );
                break;
              case 'reveal':
                break;
              case 'retry':
                row.status = 'queued';
                row.retryable = false;
                break;
              case 'first':
                rows.items = [row, ...rows.items.filter((item) => item.id !== args.id)];
                break;
              default:
                throw Error('unexpected queue action');
            }
            return structuredClone(rows);
          }
          case 'choose_output':
            (window.exportExtensions ??= []).push(args?.extension ?? 'mp4');
            if (!window.exportChoices?.length) throw Error('未预期的保存对话框');
            return window.exportChoices.shift();
          case 'verify_editor_movie':
            (window.movieChecks ??= []).push(structuredClone(args));
            if (window.movieUnavailable) throw Error('无法读取本次成片。');
            if (window.holdMovieCheck)
              await new Promise((resolve) => {
                window.finishMovieCheck = resolve;
              });
            return !window.movieChanged && args.id === saved.id && args.revision === saved.revision;
          case 'start_render': {
            const id = 'render' + ++task;
            if (args.job.kind === 'visual-analysis') {
              const { reviewKey, request } = args.job;
              const receive = reviews.get('visual-analysis-' + reviewKey);
              if (!receive || args.preview) throw Error('画面分析未绑定独立任务');
              (window.visionJobs ??= []).push(args.job);
              const vector = new Float32Array(512);
              vector[request.query === '水下' ? 1 : 0] = 1;
              const feature = btoa(String.fromCharCode(...new Uint8Array(vector.buffer)));
              let data = request.queries ? { features: request.queries.map(() => feature) } : { feature };
              if (request.type === 'scenes')
                data = {
                  scenes: [{ startFrame: 0, endFrame: 300, posterFrame: 6, labels: ['海边沙滩'], feature }],
                };
              if (request.type === 'reframe')
                data = {
                  track: {
                    points: [
                      { frame: request.start, x: 0.2, y: 0.5 },
                      { frame: request.start + request.frames - 1, x: 0.8, y: 0.5 },
                    ],
                  },
                  samples: 2,
                  uncertain: 0,
                };
              if (request.type === 'subject') {
                const run = [141, 0, 141, 255];
                const encoded = btoa(String.fromCharCode(...Array.from({ length: 8 }, () => run).flat()))
                  .replaceAll('+', '-')
                  .replaceAll('/', '_');
                data = {
                  width: 854,
                  height: 480,
                  uncertainFrames: [],
                  mask: {
                    version: 1,
                    start: request.start,
                    width: 16,
                    height: 16,
                    mode: 'cutout',
                    inverted: false,
                    feather: 0,
                    frames: new Array(request.frames).fill(encoded),
                  },
                };
              }
              const done = () =>
                receive({ payload: { type: 'visual-analysis', reviewKey, task_id: id, data } });
              if (window.deferVision) window.finishVision = done;
              else setTimeout(done, 25);
              return id;
            }
            if (args.preview && args.job.timeline) window.storyTrial = structuredClone(args.job.timeline);
            if (args.preview) window.lastPreviewSettings = args.job.previewSettings;
            if (args.preview && args.job.timeline?.nested?.length)
              window.nestedPreview = structuredClone(args.job);
            if (args.job.kind === 'review-timeline' && args.job.framing === true) {
              const { reviewKey, coverage } = args.job;
              const receive = reviews.get('review-timeline-' + reviewKey);
              if (!receive || args.preview) throw Error('取景分析没有绑定当前审片任务');
              const { startFrame, endFrame } = coverage[0];
              window.framingJobs.push(structuredClone(args.job));
              window.finishFraming = (mode = 'face') => {
                const moving = mode === 'moving' || mode === 'fromCenter';
                const count = Math.min(moving ? 30 : 6, endFrame - startFrame);
                const samples = Array.from({ length: count }, (_, index) => ({
                  frame: startFrame + Math.floor(((endFrame - startFrame) * index) / count),
                  focus: mode === 'uncertain' ? 0.5 : 0.8,
                  confidence: mode === 'uncertain' ? 0.01 : mode === 'weak' ? 0.38 : 0.95,
                  faces:
                    moving || mode === 'face' || mode === 'clipped'
                      ? [
                          {
                            x:
                              mode === 'fromCenter'
                                ? 0.425 + Math.max(0, index - 2) * 0.013
                                : moving
                                  ? 0.03 + 0.026 * index
                                  : 0.7 + (index % 2) * 0.002,
                            y: mode === 'clipped' && index === 0 ? 0.02 : 0.4,
                            width: 0.15,
                            height: 0.2,
                          },
                        ]
                      : [],
                }));
                receive({
                  payload: {
                    type: mode === 'error' ? 'error' : 'review-timeline',
                    task_id: id,
                    reviewKey,
                    frames: 300,
                    framing: { width: 240, height: 320, samples },
                  },
                });
              };
              return id;
            }
            if (!args.preview) {
              if (!window.exportCalls) throw Error('不允许真实导出');
              window.exportCalls.push(structuredClone(args));
              window.emitExport = (event) => render({ payload: { type: 'progress', task_id: id, ...event } });
              for (const event of window.earlyEvents ?? []) window.emitExport(event);
              return id;
            }
            const ready = () =>
              render({
                payload: { task_id: id, type: 'preview', url: 'https://local-preview.invalid/' + id },
              });
            if (window.holdPreview) window.finishPreview = ready;
            else setTimeout(ready, 15);
            return id;
          }
          case 'audio_workbench': {
            const r = args.request;
            window.audioCalls.push(structuredClone(r));
            if (window.deferAudio) {
              return new Promise((resolve) => audioTasks.set(r.id, resolve));
            }
            if (r.mode === 'meters') {
              const frames = Math.max(
                ...[...r.timeline.clips, ...(r.timeline.nested ?? [])].map(
                  (clip) => clip.start + clip.duration
                )
              );
              const ticks = Math.ceil((frames * 20) / 30);
              const groups = r.timeline.master?.buses ?? [];
              return {
                rate: 20,
                loudness: {
                  integrated: -19.5,
                  truePeak: -1.4,
                  range: 5.2,
                  momentary: Array(Math.ceil(frames / 3)).fill(-22),
                  shortTerm: Array(Math.ceil(frames / 3)).fill(-18),
                },
                channels: [
                  ...r.timeline.tracks.map((track) => track.id),
                  ...groups.map((bus) => bus.id),
                  null,
                ].map((id, index) => ({
                  id,
                  peaks: Array.from(
                    { length: ticks * 2 },
                    (_, point) => (point % 2 ? 0.1 : 0.4) * (index + 1) * (point < ticks ? 0.5 : 1)
                  ),
                })),
              };
            }
            if (r.mode === 'loudness')
              return r.clipIds.map((id, index) => ({
                id,
                integrated: index ? -12 : -24,
                truePeak: index ? -4 : -9,
              }));
            if (r.mode === 'sync') return { offsetFrames: 90, matchedFrames: 50, confidence: 0.97 };
            if (r.mode === 'export') return !window.cancelWave;
            throw Error('invalid');
          }
          case 'cancel_audio_workbench': {
            const done = audioTasks.get(args.id);
            audioTasks.delete(args.id);
            done?.(null);
            return;
          }
          case 'media_visuals':
            window.mediaCalls.push(structuredClone(args.request));
            if (args.request.poster) {
              const canvas = document.createElement('canvas');
              canvas.width = 448;
              canvas.height = 252;
              const brush = canvas.getContext('2d');
              brush.fillStyle = '#405e6b';
              brush.fillRect(0, 0, 448, 252);
              return { mode: 'thumbnails', images: [canvas.toDataURL('image/jpeg')] };
            }
            if (args.request.mode === 'scenes') return { mode: 'scenes', sceneFrames: [90, 180] };
            return { mode: args.request.mode, images: [], peaks: args.request.mode === 'peak' ? [0.25] : [] };
          case 'check_editor_revision':
            if (
              window.exportCalls &&
              (window.staleExport || args.id !== saved.id || args.revision !== saved.revision)
            )
              throw Error('工程版本已变化，请重新打开工程。');
            return;
          case 'cancel_render':
            if (args?.reviewKey) {
              window.framingCancels.push(args.reviewKey);
              return;
            }
            if (window.cancelEvent) window.emitExport(window.cancelEvent);
            return;
          case 'close_mcp':
          case 'cancel_media_visuals':
            return;
          default:
            throw Error('未模拟的调用 ' + name);
        }
      },
    },
  };
}
function respondToPlayer() {
  let frame = 0;
  let version = 0;
  let ranges = [];
  window.addEventListener('message', (event) => {
    const d = event.data;
    if (d?.type === 'likeai-preview-cache-request') {
      if (d.action === 'cancel') return;
      if (d.action === 'warm') ranges = window.partialCache ? [] : [{ start: d.start, end: d.end }];
      parent.postMessage(
        {
          type: 'likeai-preview-cache-reply',
          id: d.id,
          result: { supported: true, fps: 30, total: 300, ranges },
        },
        event.origin
      );
      return;
    }
    if (d?.type !== 'likeai-preview-command') return;
    if (d.version) version = d.version;
    if (d.action === 'seek' || d.action === 'scrub') frame = d.frame;
    if (d.action === 'step') frame = Math.max(0, Math.min(299, frame + d.frame));
    parent.postMessage(
      {
        type: 'likeai-preview-state',
        previewId: d.previewId,
        seekId: d.seekId,
        ready: true,
        mediaReady: true,
        error: '',
        duration: 10,
        fps: 30,
        frame,
        target: null,
        captionVersion: version,
      },
      event.origin
    );
  });
}
async function exercise(t, action, simulateMcp = false, music = false, options = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CC_CHROMIUM, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(installBridge, { simulateMcp, music, ...options });
  const sample = options.subjectFrames
    ? execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=854x480:rate=30:duration=1',
        '-an',
        '-c:v',
        'libx264',
        '-bf',
        '0',
        '-movflags',
        ['frag_keyframe', 'empty_moov'].join('+'),
        '-f',
        'mp4',
        'pipe:1',
      ])
    : options.sourceMonitor && process.env.CC_SOURCE_SAMPLE
      ? readFileSync(process.env.CC_SOURCE_SAMPLE)
      : undefined;
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin ===
        (options.subjectFrames ? 'https://talkpreview.localhost' : 'https://talkpreview.invalid') &&
      url.pathname.startsWith('/source/') &&
      sample
    ) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
      const start = match ? Number(match[1]) : 0;
      const end = Math.min(sample.length, match?.[2] ? Number(match[2]) + 1 : sample.length);
      return route.fulfill({
        status: match ? 206 : 200,
        contentType: 'video/mp4',
        body: sample.subarray(start, end),
        headers: {
          'access-control-allow-origin': origin,
          'accept-ranges': 'bytes',
          ...(match ? { 'content-range': 'bytes ' + start + '-' + (end - 1) + '/' + sample.length } : {}),
        },
      });
    }
    if (url.origin === 'https://local-preview.invalid')
      return route.fulfill({
        contentType: 'text/html',
        body: '<script>(' + respondToPlayer.toString() + ')()</script>',
      });
    if (url.origin !== origin) return route.abort();
    const path = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    return path.startsWith(dist + sep) && existsSync(path)
      ? route.fulfill({ path })
      : route.fulfill({ status: 404, body: '' });
  });
  await page.goto(origin);
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const open = async () => {
    await button('打开工程').click();
    await page.locator('.project-summary').first().click();
    await page.locator('.project-summary').first().waitFor({ state: 'hidden' });
  };
  try {
    if (options.macMode !== 'handoff' && !options.newAgents) await open();
    await action({ page, button, open });
    assert.deepEqual(errors, []);
  } catch (error) {
    t.diagnostic(JSON.stringify({ errors, screen: (await page.locator('body').innerText()).slice(-900) }));
    throw error;
  }
}
test('窗口、工作台标志和可选登录弹窗使用荔剪名称，跳过后返回原工程', (t) =>
  exercise(t, async ({ page, button }) => {
    const name = 'LycheeCut（荔剪）';
    assert.equal(await page.title(), name);
    const mark = page.locator('.studio-project .studio-logo');
    assert.equal(await mark.getAttribute('alt'), name);
    assert.equal(await mark.getAttribute('src'), '/lycheecut.png');
    await mark.evaluate((img) => img.decode());
    assert.equal(await page.locator('link[rel=icon]').getAttribute('href'), '/lycheecut.png');
    await button('登录（可选）').click();
    const heading = page.getByRole('heading', { name, exact: true });
    await heading.waitFor();
    const logo = page.locator('.login-hero img');
    await logo.evaluate((img) => img.decode());
    assert.equal(await logo.getAttribute('src'), await mark.getAttribute('src'));
    const bounds = await logo.boundingBox();
    assert.ok(bounds && Math.abs(bounds.width - bounds.height) < 1);
    await button('跳过，先用本地剪辑').click();
    await heading.waitFor({ state: 'hidden' });
    assert.ok(await mark.isVisible());
  }));

test('只有主时间线时自定义名称可保存重开', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await button('重命名时间线').click();
    await page.getByLabel('时间线名称', { exact: true }).fill('演出现场');
    await button('确定').click();
    await page.waitForFunction(() => window.savedDraft().timeline_book?.tabs[0].name === '演出现场');
    await open();
    await page.getByRole('tab', { name: '演出现场', selected: true }).waitFor();
  }));
test('父时间线只有嵌套序列时可预览、返回、撤销和重开，子草稿不写入渲染快照', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await button('新建空白时间线').click();
    await page.getByRole('tab', { name: '时间线 2', selected: true }).waitFor();
    await button('重命名时间线').click();
    await page.getByLabel('时间线名称', { exact: true }).fill('总剪');
    await button('确定').click();
    await button('嵌套序列').click();
    const dialog = page.getByRole('dialog', { name: '嵌套序列' });
    await dialog.getByRole('button', { name: '插入', exact: true }).click();
    await dialog.getByRole('button', { name: '进入子序列' }).click();
    await page.getByRole('tab', { name: '主剪辑', selected: true }).waitFor();
    await button('返回父时间线 总剪').click();
    await page.waitForFunction(
      () => window.nestedPreview?.timeline?.sequenceSources?.main?.timeline?.clips?.length === 1
    );
    assert.deepEqual(await page.evaluate(() => Object.keys(window.nestedPreview.assets)), ['asset_test']);
    await button('调音台').click();
    await button('主输出 导出 WAV').click();
    const mix = await page.evaluate(() => window.audioCalls.find((call) => call.mode === 'export'));
    assert.deepEqual(mix.assets, { asset_test: 'sample' });
    assert.equal(mix.timeline.sequenceSources.main.timeline.clips[0].asset, 'asset_test');
    assert.doesNotMatch(JSON.stringify(mix), /这是开头|\/fixture|video\.mp4/);
    await button('关闭调音台').click();
    await button('撤销').click();
    await page.waitForFunction(
      () =>
        window.savedDraft().timeline_book?.tabs?.length === 2 &&
        !window.savedDraft().timeline.nested &&
        !window.savedDraft().timeline.clips.length
    );
    await button('重做').click();
    await page.waitForFunction(() => window.savedDraft().timeline.nested?.length === 1);
    const saved = await page.evaluate(() => window.savedDraft());
    assert.equal('sequenceSources' in saved.timeline, false);
    assert.equal(saved.timeline.nested[0].duration, 300);
    await open();
    await page.getByRole('tab', { name: '总剪', selected: true }).waitFor();
    await button('嵌套序列').click();
    await dialog.locator('.sequence-row').first().click();
    await dialog.getByLabel('时长（帧）').fill('120');
    await dialog.getByRole('button', { name: '应用', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.savedDraft().timeline.nested?.[0].duration === 120);
  }));

test('多机位取消对齐保留偏移，实时切镜后生成独立时间线并保留完整主声', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('多机位').click();
      const dialog = page.locator('dialog.camera-desk');
      const action = (name) => dialog.getByRole('button', { name, exact: true });
      await action('片头.mp4').click();
      await action('侧机位.mp4').click();
      const offset = dialog.getByLabel('机位 2 偏移帧');
      await offset.fill('0.5');
      await offset.blur();
      assert.equal(await action('进入监看').isDisabled(), true);
      await offset.fill('');
      assert.equal(await action('进入监看').isDisabled(), true);
      await offset.fill('5');
      await page.evaluate(() => (window.deferAudio = true));
      await action('按原声对齐').click();
      await page.waitForFunction(() => window.audioCalls.some((call) => call.mode === 'sync'));
      await action('取消对齐').click();
      await page.waitForFunction(() => window.handled.includes('cancel_audio_workbench'));
      assert.equal(await offset.inputValue(), '5');
      await page.evaluate(() => (window.deferAudio = false));
      await action('按原声对齐').click();
      await dialog.getByText('已对齐 2 路原声').waitFor();
      assert.equal(await offset.inputValue(), '90');
      await page.setViewportSize({ width: 660, height: 720 });
      const summary = await dialog.locator('.camera-setup footer').boundingBox();
      const actions = await dialog.locator('.ui-dialog-footer').boundingBox();
      assert.ok(summary && actions && summary.y + summary.height <= actions.y + 1);
      await page.setViewportSize({ width: 1360, height: 900 });
      if (!process.env.CC_SOURCE_SAMPLE) {
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips.length), 1);
        return;
      }
      await action('进入监看').click();
      await action('播放多机位').click();
      await page.waitForFunction(
        () => Number(document.querySelector('input[aria-label="多机位位置"]').value) > 4
      );
      await page.keyboard.press('2');
      await dialog.getByRole('img', { name: '主画面 · 机位 2' }).waitFor();
      await action('暂停多机位').click();
      await action('生成多机位时间线').click();
      await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
      const { timeline, timeline_book } = await page.evaluate(() => window.savedDraft());
      assert.equal(timeline_book.tabs[0].draft.timeline.clips[0].duration, 300);
      assert.equal(timeline.clips[0].in, 90);
      assert.equal(timeline.clips[1].asset, 'asset_second');
      assert.ok(timeline.clips.slice(0, 2).every((clip) => clip.audioMuted));
      assert.deepEqual(
        timeline.clips
          .filter((clip) => clip.track === 'a1')
          .map((clip) => [clip.asset, clip.start, clip.in, clip.duration]),
        [['asset_test', 0, 90, 210]]
      );
    },
    false,
    false,
    { sourceMonitor: true, multicam: true }
  ));

test('副本切回主剪辑不产生撤销，重开保留两条画幅', (t) =>
  exercise(t, async ({ page, button, open }) => {
    const tab = (name) => page.getByRole('tab', { name, exact: true });
    await button('+ 新时间线').click();
    await button('片段属性').click();
    await page.getByLabel('工程画幅', { exact: true }).first().click();
    await page.getByText('横屏 16:9', { exact: true }).last().click();
    await tab('主剪辑').click();
    assert.equal(await button('撤销').isDisabled(), true);
    await page.waitForFunction(() => window.savedDraft().timeline_book?.activeId === 'main');
    await open();
    await tab('时间线 2').click();
    await page.waitForFunction(() => window.savedDraft().timeline.width === 1920);
    await tab('主剪辑').click();
    await page.waitForFunction(() => window.savedDraft().timeline.width === 1080);
  }));
test('文稿候选仅在确认后写入，一步撤销', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('文稿精剪').click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    await button('剪掉选中').click();
    await button('应用删句').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 1);
    await page.waitForFunction(
      () => Number(document.querySelector('.edit-cursor-layer')?.dataset.cursors) === 2
    );
    assert.match(await page.locator('.cursor-status').textContent(), /已应用 · 1 项/);
    assert.equal(await page.locator('.cursor-status img').count(), 0);
    assert.equal(
      await page.evaluate(() => window.savedDraft().timeline.clips.reduce((sum, c) => sum + c.duration, 0)),
      240
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 2);
  }));
test('AI 修改两项后只接受调音，重新预览再写入一次', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await page.locator('.local-edit-assistant textarea').last().fill('调整音量和字幕');
    await button('发送剪辑要求').click();
    await page.locator('.local-edit-candidate input[type="checkbox"]').nth(1).uncheck();
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -3);
    assert.equal(await page.evaluate(() => window.savedDraft().editing.captions[1].text), '第二句');
    const motion = page.locator('.edit-cursor-layer');
    assert.match(await motion.innerText(), /已应用.*1 项/);
    assert.doesNotMatch(await motion.textContent(), /校对字幕|第二句/);
    assert.match(await motion.textContent(), /调节音量/);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'check_editor_revision').length),
      1
    );
  }));
test('模板入口及 Esc 返回不破坏主剪辑', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('选择模板').click();
    await page
      .getByRole('button', { name: /返回多轨/ })
      .first()
      .waitFor();
    await page.keyboard.press('Escape');
    await button('+ 新时间线').waitFor();
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips.length), 1);
  }));
test('收起属性后重新导出，可调取景并保留母版，窄窗仍可达', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await page.locator('.workspace-menu-check').filter({ hasText: '属性' }).click();
    await page.locator('.workspace-menu-check').filter({ hasText: '时间线' }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.studio-timeline').isVisible(), false);
    await button('导出').click();
    await page.getByLabel('导出画幅', { exact: true }).first().click();
    await page.getByText('竖屏 9:16', { exact: true }).last().click();
    const frame = page.locator('.delivery-window');
    await frame.waitFor();
    const r = await frame.boundingBox();
    assert.ok(r.width > 0);
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2 + 22, r.y + r.height / 2);
    await page.mouse.up();
    const changed = await frame.boundingBox();
    assert.ok(changed.x > r.x);
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.width), 1080);
    await button('工作区').click();
    await button('恢复默认布局').click();
    await page.setViewportSize({ width: 760, height: 720 });
    await button('导出').click();
    await page.getByText('仅本次导出', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.studio-shade').waitFor({ state: 'hidden' });
    assert.ok(await page.locator('.studio-timeline').isVisible());
  }));
const segmentProgress = {
  stage: 'segment-render',
  completed_chunks: 2,
  total_chunks: 5,
  reused_chunks: 1,
  backend: 'cpu',
  percent: 38,
};
async function prepareSegmentExport(page, button) {
  await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
  await page.evaluate(() => {
    window.exportChoices = ['/fixture/first.mp4', null, '/fixture/second.mp4'];
    window.exportCalls = [];
  });
  await button('导出').click();
}

async function exportQualityMovie(
  page,
  button,
  { fps = 60, frames = 600, offset = 0, startFrame = 240, endFrame = 242, kind = 'audio_peak' } = {}
) {
  await prepareSegmentExport(page, button);
  if (offset) await selectDeliveryOption(page, '导出范围', '入点到出点');
  if (fps !== 30) await selectDeliveryOption(page, '输出帧率', fps + ' fps');
  await button(fps === 30 && !offset ? '导出视频' : '导出所选版本').click();
  await page.locator('.export-waiting').waitFor();
  const job = await page.evaluate(() => window.exportCalls.at(-1).job);
  assert.equal(job.delivery?.start ?? 0, offset);
  assert.equal(job.delivery?.profile?.fps ?? 30, fps);
  // 使用实际提交的工程和内存样本产生报告。配乐区间必须由台词、轨道、增益与变速共同检出。
  const samples = (frames * 48000) / fps;
  const stream = { start_time: 0, duration: frames / fps };
  const signals = qualitySignals({ frames, fps, picture: stream, sound: stream, samples });
  const audio = Buffer.alloc(samples * 4, 8);
  if (kind === 'audio_peak') {
    for (let frame = startFrame; frame < endFrame; frame++)
      audio.writeInt16LE(32767, (frame * 48000 * 4) / fps);
  }
  signals.audio(audio);
  for (let frame = 0; frame < frames; frame++) signals.video(Buffer.alloc(256, 32 + (frame % 190)));
  const quality = movieQuality(job, 300, signals.finish(), frames, fps, offset);
  assert.deepEqual(
    quality.issues.map((issue) => [issue.kind, issue.startFrame, issue.endFrame]),
    [[kind, startFrame, endFrame]]
  );
  const result = {
    type: 'result',
    output: job.output.path,
    verifiedSha256: 'a'.repeat(64),
    verifiedFrames: frames,
    audioSamples: samples,
    subtitle_pass: true,
    quality,
  };
  await page.evaluate((event) => window.emitExport(event), result);
  await page.locator('.quality-report').waitFor();
  return result;
}

async function expectReadOnlyQuality(page) {
  const report = page.locator('.quality-report');
  await report.waitFor();
  assert.equal(await report.getByRole('listitem').count(), 1);
  assert.equal(await report.locator('button').count(), 0);
  assert.match(await page.locator('.delivery-saved').innerText(), /只读/);
  assert.equal(await page.getByRole('button', { name: '应用质检修复' }).count(), 0);
}

test('成片质检 · 60 fps 的第 240 帧在工程第 4 秒，生成和应用前都核对同一文件', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await button('预览修复').click();
    await button('应用质检修复').waitFor();
    assert.match(await page.locator('.whole-review').innerText(), /原片 4\.00 秒/);
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.master?.gainDb), undefined);
    await button('应用质检修复').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().timeline.master?.gainDb === -3);
    const checks = await page.evaluate(() => window.movieChecks);
    assert.equal(checks.length, 2);
    assert.deepEqual(checks[0], {
      path: '/fixture/first.mp4',
      expected: 'a'.repeat(64),
      workspaceId: 'test',
      id: 'sample-project',
      revision: 'r1',
    });
    assert.deepEqual(checks[1], checks[0]);
  }));

test('成片质检 · 选区内 60 fps 奇数起帧向下取整，定位等当前预览就绪且只启动一次', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await exportQualityMovie(page, button, { offset: 30, frames: 480, startFrame: 181, endFrame: 182 });
      await page.evaluate(() => {
        window.holdPreview = true;
      });
      await page.locator('.quality-report').getByRole('button', { name: '定位' }).click();
      await page.waitForFunction(() => !!window.finishPreview);
      await page.evaluate(() => {
        window.holdPreview = false;
        window.finishPreview();
      });
      await page
        .locator('.playback-time')
        .filter({ hasText: /^00:00:04:00/ })
        .waitFor();
      assert.equal(
        await page.evaluate(() => window.handled.filter((name) => name === 'start_render').length),
        3
      );
      await button('预览修复').click();
      await button('应用质检修复').waitFor();
      assert.match(await page.locator('.whole-review').innerText(), /原片 4\.00 秒/);
    },
    false,
    false,
    { range: { inFrame: 30, outFrame: 270 } }
  ));

for (const { fps, inFrame, outFrame, offset, frames, startFrame, endFrame, automation } of [
  { fps: 25, inFrame: 60, outFrame: 270, offset: 60, frames: 175, startFrame: 50, endFrame: 100 },
  // 成片 82 帧反推得到 103 个工程帧，必须裁回实际选区 [78, 180)，否则配乐不能覆盖整个疑点。
  { fps: 24, inFrame: 78, outFrame: 180, offset: 78, frames: 82, startFrame: 34, endFrame: 82 },
  {
    fps: 50,
    inFrame: 60,
    outFrame: 270,
    offset: 30,
    frames: 175,
    startFrame: 50,
    endFrame: 100,
    automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
  },
])
  test('成片质检 · ' + fps + ' fps 选区的疑点只修改覆盖对应台词的第二段配乐', (t) =>
    exercise(
      t,
      async ({ page, button }) => {
        await exportQualityMovie(page, button, {
          fps,
          offset,
          frames,
          startFrame,
          endFrame,
          kind: 'music_mask',
        });
        await button('预览修复').click();
        await button('应用质检修复').waitFor();
        assert.match(
          await page.locator('.whole-review').innerText(),
          automation ? /原片 2\.00 秒/ : /原片 4\.00 秒/
        );
        await button('应用质检修复').click();
        await button('确认').click();
        await page.waitForFunction(() =>
          window.savedDraft().timeline.clips.some((clip) => clip.volume_db === -3)
        );
        assert.deepEqual(
          await page.evaluate(() => window.savedDraft().timeline.clips.map((clip) => clip.volume_db)),
          [0, 0, -3]
        );
      },
      false,
      true,
      { range: { inFrame, outFrame }, automation }
    )
  );

test('成片质检 · 24 fps 选区最后一帧定位在出点之前', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      // [18, 120) 共 102 个工程帧，成片 82 帧。最后一帧只覆盖第 119 帧。
      await exportQualityMovie(page, button, {
        fps: 24,
        offset: 18,
        frames: 82,
        startFrame: 81,
        endFrame: 82,
      });
      await page.locator('.quality-report').getByRole('button', { name: '定位' }).click();
      await page
        .locator('.playback-time')
        .filter({ hasText: /^00:00:03:29/ })
        .waitFor();
      await button('预览修复').click();
      await button('应用质检修复').waitFor();
      assert.match(await page.locator('.whole-review').innerText(), /原片 3\.97 秒/);
    },
    false,
    false,
    { range: { inFrame: 18, outFrame: 120 } }
  ));

test('成片质检 · 切换烧录后完整核验回执不能回退成可操作的旧报告', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button, { fps: 30, frames: 300 });
    await button('预览修复').waitFor();
    await page.getByRole('checkbox', { name: '烧录字幕' }).uncheck();
    await expectReadOnlyQuality(page);
    await page.getByRole('checkbox', { name: '烧录字幕' }).check();
    await expectReadOnlyQuality(page);
  }));

test('成片质检 · 工程变化后放弃等待中的定位，即使预览进程仍然相同', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await page.evaluate(() => {
      window.holdPreview = true;
    });
    await page.locator('.quality-report').getByRole('button', { name: '定位' }).click();
    await page.waitForFunction(() => !!window.finishPreview);
    assert.equal(await page.locator('.quality-report button').count(), 0);
    await page.getByRole('checkbox', { name: '烧录字幕' }).uncheck();
    await page.evaluate(() => window.finishPreview());
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await expectReadOnlyQuality(page);
    assert.match(await page.locator('.playback-time').innerText(), /^00:00:00:00/);
  }));

test('成片质检 · 普通导出使用完整回执，对照原片期间不能替换已预览的候选', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button, { fps: 30, frames: 300, startFrame: 120, endFrame: 121 });
    await page
      .locator('.delivery-saved')
      .getByText(/文件核验通过/)
      .waitFor();
    await button('预览修复').click();
    await page.locator('.whole-review button:enabled').filter({ hasText: '应用质检修复' }).waitFor();
    await button('对照原片').click();
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('导出').click();
    await page.locator('.quality-report').waitFor();
    assert.equal(await page.locator('.quality-report button').count(), 0);
    assert.equal(await page.evaluate(() => window.movieChecks.length), 2);
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.master?.gainDb), undefined);
  }));

test('成片质检 · 复制时间线后内容相同也只能查看原报告', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await button('+ 新时间线').click();
    await page.getByRole('tab', { name: '时间线 2' }).waitFor();
    await button('导出').click();
    await expectReadOnlyQuality(page);
  }));

test('成片质检 · 原生核验失败时只读，不允许再次从失效回执发起修复', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await page.evaluate(() => {
      window.movieUnavailable = true;
    });
    await button('预览修复').click();
    await page.waitForFunction(() => window.movieChecks?.length === 1);
    await expectReadOnlyQuality(page);
  }));

test('成片质检 · 同名新导出不能接收前一任务迟到的核验结果', (t) =>
  exercise(t, async ({ page, button }) => {
    const first = await exportQualityMovie(page, button);
    await page.evaluate(() => {
      window.holdMovieCheck = true;
      window.exportChoices = ['/fixture/first.mp4'];
    });
    await button('预览修复').click();
    await page.waitForFunction(() => !!window.finishMovieCheck);
    await page.getByLabel('输出帧率', { exact: true }).first().scrollIntoViewIfNeeded();
    await selectDeliveryOption(page, '输出帧率', '60 fps');
    await button('导出所选版本').click();
    await page.locator('.export-waiting').waitFor();
    await page.evaluate((event) => window.emitExport(event), { ...first, verifiedSha256: 'b'.repeat(64) });
    await page.locator('.quality-report').waitFor();
    assert.equal(await button('预览修复').count(), 1);
    await page.evaluate(() => {
      window.holdMovieCheck = false;
      window.finishMovieCheck();
    });
    await button('预览修复').waitFor();
    assert.equal(await button('应用质检修复').count(), 0);
    await button('预览修复').click();
    await button('应用质检修复').waitFor();
    assert.deepEqual(await page.evaluate(() => window.movieChecks.map((check) => check.expected)), [
      'a'.repeat(64),
      'b'.repeat(64),
    ]);
  }));

test('成片质检 · 回执文件与实际选址不符时不登记该文件和报告', (t) =>
  exercise(t, async ({ page, button }) => {
    const first = await exportQualityMovie(page, button);
    await page.evaluate(() => {
      window.exportChoices = ['/fixture/second.mp4'];
    });
    await selectDeliveryOption(page, '输出帧率', '60 fps');
    await button('导出所选版本').click();
    await page.locator('.export-waiting').waitFor();
    await page.evaluate((event) => window.emitExport(event), first);
    await page.locator('.export-waiting').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.delivery-saved').count(), 0);
    assert.equal(await button('预览修复').count(), 0);
  }));

test('成片质检 · 预览后成片被替换，确认也不写入时间线', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await button('预览修复').click();
    await button('应用质检修复').click();
    await page.evaluate(() => {
      window.movieChanged = true;
    });
    await button('确认').click();
    await page.waitForFunction(
      () => window.movieChecks?.length === 2 || window.savedDraft().timeline.master?.gainDb === -3
    );
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.master?.gainDb), undefined);
    assert.equal(
      await page.locator('.whole-review button:enabled').filter({ hasText: '应用质检修复' }).count(),
      0
    );
    await button('导出').click();
    await expectReadOnlyQuality(page);
  }));

test('成片质检 · 核验中工程改变不能再生成候选，忙时不重复核验', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await page.evaluate(() => {
      window.holdMovieCheck = true;
    });
    await button('预览修复').click();
    await page.waitForFunction(() => !!window.finishMovieCheck);
    assert.equal(await page.locator('.quality-report button:enabled').count(), 0);
    await page.getByRole('checkbox', { name: '烧录字幕' }).uncheck();
    await page.evaluate(() => window.finishMovieCheck());
    await page.waitForFunction(() => !window.savedDraft().subtitles);
    assert.equal(await button('应用质检修复').count(), 0);
    assert.equal(await page.locator('.quality-report button:enabled').count(), 0);
    assert.equal(await page.evaluate(() => window.movieChecks.length), 1);
  }));

test('成片质检 · 保留 AI 候选，即使暂未勾选改动也不可用质检修复覆盖', (t) =>
  exercise(t, async ({ page, button }) => {
    await exportQualityMovie(page, button);
    await page.evaluate(() => {
      window.holdMovieCheck = true;
    });
    await button('预览修复').click();
    await page.waitForFunction(() => !!window.finishMovieCheck);
    await button('AI 剪辑').click();
    await page.locator('.local-edit-assistant textarea').last().fill('调整音量和字幕');
    await button('发送剪辑要求').click();
    const choices = page.locator('.local-edit-candidate input[type="checkbox"]');
    await choices.nth(1).waitFor();
    await page.evaluate(() => window.finishMovieCheck());
    await choices.nth(1).uncheck();
    await choices.first().uncheck();
    await button('导出').click();
    await page.locator('.quality-report').waitFor();
    assert.equal(await choices.count(), 2);
    assert.equal(await page.locator('.quality-report button').count(), 0);
    assert.equal(await button('应用质检修复').count(), 0);
    await choices.first().check();
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -3);
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.master?.gainDb), undefined);
  }));
test('分段导出 · 保留进度后再次选址，取消选址不提交，沿用多轨校验与成片回执', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await button('导出视频').click();
    const waiting = page.locator('.export-waiting');
    await waiting.waitFor();
    await page.evaluate((event) => window.emitExport(event), segmentProgress);
    await waiting.getByText('38%').waitFor();
    const progress = await waiting.innerText();
    for (const text of ['渲染', '2/5', '复用 1', 'CPU', '暂停并保留进度'])
      assert.ok(progress.includes(text), progress);
    await button('暂停并保留进度').click();
    const resume = button('继续导出');
    await resume.click();
    assert.equal(await page.evaluate(() => window.exportCalls.length), 1);
    await resume.click();
    await page.waitForFunction(() => window.exportCalls.length === 2);
    const [first, second] = await page.evaluate(() => window.exportCalls);
    assert.equal(first.job.verifyMovie, true);
    assert.ok(first.savedExport);
    assert.equal(first.job.output.path, '/fixture/first.mp4');
    assert.equal(second.job.output.path, '/fixture/second.mp4');
    assert.deepEqual(second, { ...first, job: { ...first.job, output: second.job.output } });
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'choose_output').length),
      3
    );
    await page.evaluate((progress) => {
      window.cancelEvent = { type: 'error', message: '媒体处理已停止或失败。' };
      window.emitExport({ ...progress, completed_chunks: 3, backend: 'nvenc' });
    }, segmentProgress);
    await waiting.getByText('38%').waitFor();
    assert.match(await waiting.innerText(), /NVENC/);
    await button('暂停并保留进度').click();
    await resume.waitFor();
    const recovery = await page.locator('.workbench-scroll').filter({ has: resume }).innerText();
    assert.ok(recovery.includes('已暂停') && recovery.includes('3/5'), recovery);
    assert.doesNotMatch(await page.locator('body').innerText(), /导出或文件核验未完成|媒体处理已停止或失败/);
    await page.getByRole('checkbox', { name: '烧录字幕' }).click();
    assert.equal(await resume.count(), 0);
  }));
test('分段导出 · 失败早于启动回执，恢复取景后重新授权，修订不符拒绝提交', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    const portrait = async () => {
      await page.getByLabel('导出画幅', { exact: true }).first().click();
      await page.getByText('竖屏 9:16', { exact: true }).last().click();
    };
    await portrait();
    await page.evaluate((event) => {
      window.earlyEvents = [event, { stage: 'audio-normalize' }, { type: 'error', message: '导出中断' }];
      window.exportChoices = ['/fixture/first.mp4', '/fixture/second.mp4', '/fixture/third.mp4'];
    }, segmentProgress);
    await button('导出所选版本').click();
    await page.waitForFunction(() => window.exportCalls.length === 1);
    const resume = button('继续导出');
    await resume.waitFor();
    await page.getByText('2/5', { exact: false }).first().waitFor();
    await page.getByRole('group', { name: '本次导出' }).getByRole('button', { name: '重置' }).click();
    assert.equal(await resume.count(), 0);
    await portrait();
    await page.evaluate(() => {
      window.staleExport = true;
      window.earlyEvents = [];
    });
    await resume.click();
    await page.waitForFunction(() => window.exportChoices.length === 1);
    assert.equal(await page.evaluate(() => window.exportCalls.length), 1);
    await page.evaluate(() => {
      window.staleExport = false;
    });
    await resume.click();
    await page.waitForFunction(() => window.exportCalls.length === 2);
    const [first, second] = await page.evaluate(() => window.exportCalls);
    assert.equal(first.job.delivery.height, 1920);
    assert.deepEqual(second.job.delivery, first.job.delivery);
    assert.equal(second.job.output.path, '/fixture/third.mp4');
    assert.equal('resume_from' in second.job, false);
    const waiting = page.locator('.export-waiting');
    for (const [stage, label] of [
      ['segment-reuse', '复用'],
      ['segment-join', '拼接'],
      ['delivery-encode', '编码'],
      ['audio-normalize', '响度'],
      ['ffmpeg-encode', '编码'],
      ['encoder-fallback', '兼容'],
    ]) {
      await page.evaluate((event) => window.emitExport(event), {
        ...segmentProgress,
        stage,
        backend: 'videotoolbox',
      });
      await waiting.getByRole('status').filter({ hasText: label }).waitFor();
      assert.match(await waiting.innerText(), /VideoToolbox/);
    }
    await page.evaluate(() => window.emitExport({ type: 'result', output: '/fixture/third.mp4' }));
    await waiting.waitFor({ state: 'hidden' });
    assert.equal(await resume.count(), 0);
  }));
test('分段导出 · 拒绝无效计数，重开后普通导出仍可收到缓存复用进度', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await prepareSegmentExport(page, button);
    await page.evaluate(() => {
      window.exportChoices = ['/fixture/first.mp4', '/fixture/second.mp4'];
    });
    await button('导出视频').click();
    const waiting = page.locator('.export-waiting');
    await waiting.waitFor();
    await page.evaluate((progress) => {
      window.emitExport({ ...progress, completed_chunks: 8 });
      window.emitExport({ type: 'error', completed_chunks: 0, total_chunks: 5 });
    }, segmentProgress);
    await waiting.waitFor({ state: 'hidden' });
    assert.equal(await button('继续导出').count(), 0);
    await open();
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('导出').click();
    await button('导出视频').click();
    await waiting.waitFor();
    await page.evaluate(
      (progress) => window.emitExport({ ...progress, stage: 'segment-reuse' }),
      segmentProgress
    );
    await waiting.getByText('38%').waitFor();
    assert.match(await waiting.innerText(), /复用 1/);
    await page.evaluate(() => window.emitExport({ type: 'cancelled' }));
    await button('继续导出').waitFor();
    const [first, second] = await page.evaluate(() => window.exportCalls);
    assert.deepEqual(second.job, { ...first.job, output: { path: '/fixture/second.mp4' } });
  }));
test('分段导出 · 外部 MCP 失败和分段进度都不授予本地续渲', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await prepareSegmentExport(page, button);
      const job = await page.evaluate(() =>
        window.mcpCall('request_export', { operationId: crypto.randomUUID() })
      );
      assert.ok(job.jobId, JSON.stringify(job));
      await page.waitForFunction(() => window.exportCalls.length === 1);
      await page.evaluate((event) => window.emitExport(event), segmentProgress);
      const waiting = page.locator('.export-waiting');
      await waiting.getByText('38%').waitFor();
      assert.equal(await button('暂停并保留进度').count(), 0);
      await page.evaluate(() => window.emitExport({ type: 'error', message: '导出中断' }));
      await waiting.waitFor({ state: 'hidden' });
      assert.equal(await button('继续导出').count(), 0);
    },
    true
  ));
test('检查器开启推近、单步撤销与时间线高度调整', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await page.locator('.editor-track-clip').filter({ hasText: '片头' }).first().click();
    await button('打开完整属性').click();
    await button('构图与运动').click();
    const motion = page.getByLabel('镜头运动', { exact: true }).first();
    await motion.scrollIntoViewIfNeeded();
    await motion.click();
    await page.getByText('推近', { exact: true }).last().click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].effects?.motion === 'in');
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.motion);
    const divider = page.getByRole('separator', { name: '时间线高度' });
    const before = await page.locator('.studio-timeline').boundingBox();
    await divider.press('ArrowUp');
    const after = await page.locator('.studio-timeline').boundingBox();
    assert.equal(after.height, before.height + 12);
    await button('音乐卡点').click();
    await page.keyboard.press('Escape');
  }));

test('画布和精剪保留播放头、原选区、AI 草稿及同一编辑历史', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('文稿精剪').click();
    await page
      .getByRole('button', { name: /第二句/ })
      .first()
      .click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    const composer = page.locator('.local-edit-assistant textarea').last();
    await composer.fill('保留这次输入');
    const preview = await page.locator('.preview-picture iframe').getAttribute('src');
    await button('沉浸画布').click();
    await button('专注预览').click();
    await page.keyboard.press('Escape');
    await button('文稿精剪').click();
    assert.equal(await page.getByLabel('选择第 1 句', { exact: true }).isChecked(), true);
    assert.equal(await composer.inputValue(), '保留这次输入');
    assert.equal(await page.locator('.preview-picture iframe').getAttribute('src'), preview);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'complete_llm_edit').length),
      0
    );
    assert.equal(await button('撤销').isDisabled(), true);
    await composer.fill('');
    await page.getByLabel('选择第 1 句', { exact: true }).uncheck();
    await page.getByLabel('修改当前字幕').fill('修改后的第二句');
    await button('更新字幕').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions[1].text === '修改后的第二句');
    await button('沉浸画布').click();
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions[1].text === '第二句');
  }));
test('试剪来回切换还能放弃，画幅预看不写入母版', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('文稿精剪').click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    await button('剪掉选中').click();
    await button('沉浸画布').click();
    await button('文稿精剪').click();
    await button('放弃候选').click();
    await button('沉浸画布').click();
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('看竖版').click();
    await page.locator('.delivery-window').waitFor();
    await button('原画幅').click();
    assert.equal(await page.locator('.delivery-window').count(), 0);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'save_editor_project').length),
      0
    );
  }));

test('工程菜单可通过键盘退出并能新建工程，空画布保留导入入口', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工程菜单').click();
    await button('新建工程').waitFor();
    await page.keyboard.press('Escape');
    await button('新建工程').waitFor({ state: 'hidden' });
    await button('工程菜单').click();
    await button('新建工程').click();
    await page.getByText('拖入视频、图片或音频', { exact: true }).waitFor();
    assert.ok(await button('收起多轨').isVisible());
    assert.ok(await button('导入素材').isVisible());
    await button('文稿精剪').click();
    await page.getByText('请在可见且未静音的主视频轨加入有声视频。', { exact: true }).waitFor();
    await button('素材库').click();
    await button('收起素材栏').click();
    assert.ok(await button('导入素材').isVisible());
  }));
test('快捷运镜和完整属性共用工程，文稿校字草稿随句子保留', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('推近').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].effects?.scale === 112);
    await button('文稿精剪').click();
    await button('运镜').click();
    assert.equal(await button('推近').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await button('推近').waitFor({ state: 'hidden' });
    const input = page.getByLabel('修改当前字幕');
    await input.fill('待确认的改字');
    await page.locator('.transcript-line button').last().click();
    assert.equal(await input.inputValue(), '第二句');
    await page.locator('.transcript-line button').first().click();
    assert.equal(await input.inputValue(), '待确认的改字');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '这是开头');
    await button('逐词高亮').click();
    await page.waitForFunction(() => window.savedDraft().editing.caption_style.word_mode === 'highlight');
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
  }));
test('拖简览与键盘逐帧定位，专注和模式切换不替换播放器', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    if (await button('收起多轨').isVisible()) await button('收起多轨').click();
    const slider = page.getByLabel('简览播放头');
    const bounds = await slider.boundingBox();
    await page.mouse.move(bounds.x + 12, bounds.y + 12);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + 20);
    await page.mouse.up();
    await page.waitForFunction(() => Number(document.querySelector('.overview input')?.value) > 180);
    const frame = Number(await slider.inputValue());
    await slider.press('ArrowLeft');
    await page.waitForFunction(
      (n) => Number(document.querySelector('.overview input')?.value) === n,
      frame - 1
    );
    await button('专注预览').click();
    await button('退出专注').click();
    await button('文稿精剪').click();
    assert.equal(Number(await slider.inputValue()), frame - 1);
    assert.equal(await page.evaluate(() => window.handled.filter((x) => x === 'start_render').length), 1);
  }));
test('两种模式及专注预览保留矩形画面四角，预览无溢出', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    for (const width of [1360, 1180, 760]) {
      await page.setViewportSize({ width, height: width === 1180 ? 640 : 820 });
      for (const mode of ['沉浸画布', '文稿精剪', '专注预览']) {
        await button(mode).click();
        await page.waitForFunction(() => document.querySelector('.studio-monitor')?.clientWidth > 0);
        const view = await page.locator('.preview-picture iframe').evaluate((el) => {
          const frame = el.getBoundingClientRect();
          const radius = getComputedStyle(el.parentElement).borderRadius;
          return { radius, width: frame.width, height: frame.height, left: frame.x, right: frame.right };
        });
        assert.equal(view.radius, '0px');
        assert.ok(view.width > 0 && Math.abs(view.width - view.height * 0.75) < 1.1);
        assert.ok(view.left >= 0 && view.right <= width);
      }
      await page.keyboard.press('Escape');
    }
  }));
test('多光标示例不写入、不调用模型，能跳过和关闭，遵守减少动态效果', (t) =>
  exercise(t, async ({ page, button }) => {
    const layer = page.locator('.edit-cursor-layer');
    const before = await page.evaluate(() => window.savedDraft());
    await button('工作区').click();
    await button('0.5×').click();
    await button('预览多光标动效').click();
    await page.waitForFunction(
      () => Number(document.querySelector('.edit-cursor-layer')?.dataset.cursors) >= 4
    );
    assert.equal(await layer.getAttribute('data-example'), 'true');
    const ink = await layer.locator('canvas').evaluate((canvas) => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((alpha, i) => i % 4 === 3 && alpha > 180);
    });
    assert.equal(ink, true);
    await button('跳过').click();
    await layer.waitFor({ state: 'detached' });
    await button('工作区').click();
    await page.getByLabel('显示剪辑光标').uncheck();
    assert.ok(await button('预览多光标动效').isDisabled());
    await page.reload();
    await button('工作区').click();
    assert.equal(await page.getByLabel('显示剪辑光标').isChecked(), false);
    assert.equal(await button('0.5×').getAttribute('aria-pressed'), 'true');
    await page.getByLabel('显示剪辑光标').check();
    await button('预览多光标动效').click();
    await button('跳过').waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await button('工作区').click();
    await page.getByText('系统已开启减少动态效果，光标动画暂停。').waitFor();
    assert.deepEqual(await page.evaluate(() => window.savedDraft()), before);
    assert.equal(
      await page.evaluate(() =>
        window.handled.some((x) => ['save_editor_project', 'complete_llm_edit'].includes(x))
      ),
      false
    );
  }));
test('取消确认不演示，AI 两项并行动画可提前停止，应用与撤销各一步', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await page.getByLabel('剪辑要求', { exact: true }).fill('调音和改字幕');
    await button('发送剪辑要求').click();
    await button('应用选中').click();
    await button('取消').click();
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(
      () => Number(document.querySelector('.edit-cursor-layer')?.dataset.cursors) === 2
    );
    await button('跳过').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -3);
    assert.equal(await page.evaluate(() => window.savedDraft().editing.captions[1].text), '新的第二句');
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === 0);
    assert.equal(await page.evaluate(() => window.savedDraft().editing.captions[1].text), '第二句');
    assert.ok(await button('撤销').isDisabled());
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
    assert.equal(
      await page.evaluate(() => window.handled.filter((n) => n === 'check_editor_revision').length),
      1
    );
  }));
test('第一次启动发现客户端，可以只自动注册，不授予工程访问', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.getByText('发现本机 Agent', { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.agentRequests.map((r) => r.action)), ['startup']);
      await button('仅注册，暂不授权').click();
      await button('确认开启自动注册').click();
      await page.getByText('已注册，待授权', { exact: true }).first().waitFor();
      assert.deepEqual(await page.evaluate(() => window.agentRequests.map((r) => r.action)), [
        'startup',
        'automatic',
      ]);
      assert.equal(await page.evaluate(() => window.grantLog.length), 0);
    },
    false,
    false,
    { macMode: 'guest', newAgents: true }
  ));

test('独立工作区的分级权限不泄漏到其他客户端或其他模式', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('Agent 连接').click();
      await button('独立本机工作区').click();
      const choice = (name) => page.locator('.agent-body > .agent-options').getByLabel(name, { exact: true });
      assert.ok(await choice('导出成片').isDisabled());
      await choice('工程读写').check();
      await choice('转写和试剪').check();
      await choice('导出成片').check();
      await choice('工程读写').uncheck();
      assert.equal(await choice('导出成片').isChecked(), false);
      await choice('工程读写').check();
      await choice('导入素材').check();
      await button('连接 Cursor').click();
      await button('确认连接').click();
      await button('断开 Cursor').waitFor();
      const writes = await page.evaluate(() => window.agentRequests.filter((r) => r.action === 'connect'));
      assert.equal(writes.length, 1);
      assert.deepEqual(writes[0].clients, ['cursor']);
      assert.deepEqual(writes[0].scope, {
        mode: 'local',
        edit: true,
        import: true,
        processing: false,
        script: false,
        preview: false,
        output: false,
      });
      assert.equal(await page.evaluate(() => window.grantLog.length), 0);
      await button('当前桌面工程').click();
      assert.equal(await choice('工程读写').isChecked(), false);
    },
    false,
    false,
    { macMode: 'guest' }
  ));

test('Agent 连接首次发现不写权限，确认只接入可用客户端，断开可取消', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('Agent 连接').click();
      await button('一键连接已安装客户端').click();
      assert.equal(
        await page.evaluate(() => window.agentRequests.some((request) => request.action === 'connect')),
        false
      );
      await button('确认连接').click();
      await button('断开 Codex').waitFor();
      const writes = await page.evaluate(() =>
        window.agentRequests.filter((request) => request.action === 'connect')
      );
      assert.equal(writes.length, 1);
      assert.deepEqual(writes[0].clients, ['codex', 'cursor']);
      assert.equal(writes[0].scope.mode, 'desktop');
      assert.equal(writes[0].scope.edit, false);
      await button('断开 Codex').click();
      await button('取消').click();
      await button('断开 Codex').click();
      await button('确认断开').click();
      await button('连接 Codex').waitFor();
      assert.ok(await button('断开 Cursor').isVisible());
      assert.equal(
        await page.evaluate(
          () => window.agentRequests.filter((request) => request.action === 'disconnect').length
        ),
        1
      );
    },
    true
  ));

test('Mac 访客能发现无界面 MCP，打开、退出面板均不读取凭据或改变授权', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('Agent 连接').click();
      await page.locator('.agent-manual summary').click();
      await button('无界面 MCP').click();
      await page.getByText(/独立本机工作区可直接在终端授权/).waitFor();
      await page.locator('.local-workspace summary').click();
      await button('查看授权命令').click();
      const command = page.locator('.local-workspace pre');
      await command.waitFor();
      assert.match(await command.innerText(), /--mcp-local grant new --agent$/);
      await page.getByLabel('生成通用 Agent 配置', { exact: true }).uncheck();
      assert.match(await command.innerText(), /--mcp-local grant new$/);
      const permission = (name) => page.locator('.local-grants').getByLabel(name, { exact: true });
      assert.ok(await permission('字幕正文').isDisabled());
      await permission('工程读写').check();
      await permission('转写和试剪').check();
      await permission('字幕正文').check();
      assert.match(await command.innerText(), /--edit --processing --script$/);
      await permission('工程读写').uncheck();
      assert.match(await command.innerText(), /--mcp-local grant new$/);
      assert.ok(await permission('字幕正文').isDisabled());
      assert.equal(await button('检查本机授权').count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('.headless-body').waitFor({ state: 'detached' });
      assert.deepEqual(
        await page.evaluate(() =>
          window.handled.filter((name) =>
            ['load_login_session', 'headless_access', 'editing_integration'].includes(name)
          )
        ),
        []
      );
    },
    false,
    false,
    { macMode: 'guest' }
  ));

test('Mac 已授权的冷启动交接只打开指定版本，管理面板确认前不改权限，弹窗期间不切换工程', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.waitForFunction(() => window.handoffLog.includes('loaded'));
      assert.deepEqual(
        await page.evaluate(() =>
          window.handoffLog.filter((step) => ['loaded', 'check', 'reject'].includes(step))
        ),
        ['check', 'loaded']
      );
      assert.equal(
        await page.evaluate(() => window.handled.filter((name) => name === 'open_editor_project').length),
        1
      );
      await button('Agent 连接').click();
      await page.locator('.agent-manual summary').click();
      await button('无界面 MCP').click();
      await button('检查本机授权').click();
      await button('授权工程清单').click();
      await button('取消').click();
      assert.deepEqual(await page.evaluate(() => window.grantLog), [
        { workspaceId: 'test', checkKeychain: true },
      ]);
      await page.evaluate(() => window.wakeHandoff());
      await page.waitForFunction(() => window.handoffLog.includes('reject'));
      await button('授权工程清单').click();
      await button('确认授权工程清单').click();
      await button('授权工程读写').waitFor();
      await page.locator('.headless-body summary').filter({ hasText: '--stdio --headless' }).click();
      const config = JSON.parse(await page.locator('.headless-body pre').innerText());
      assert.deepEqual(config.mcpServers['lycheecut-headless'].args, ['--stdio', '--headless']);
      await button('撤销账号工作区授权').click();
      await button('确认撤销账号工作区授权').click();
      await button('授权工程清单').waitFor();
      assert.deepEqual(await page.evaluate(() => window.grantLog.filter((args) => 'enabled' in args)), [
        { workspaceId: 'test', enabled: true, edit: false },
        { workspaceId: 'test', enabled: false },
      ]);
      await page
        .locator('.headless-access')
        .getByRole('button', { name: '关闭', exact: true })
        .last()
        .click();
    },
    false,
    false,
    { macMode: 'handoff' }
  ));

test('账号连接需单独核对授权代次，注册时不把凭据交给界面', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.waitForFunction(() => window.handoffLog.includes('loaded'));
      await button('Agent 连接').click();
      await button('账号工作区').click();
      assert.equal(await button('连接 Cursor').isDisabled(), true);
      await page.locator('.agent-manual summary').click();
      await button('无界面 MCP').click();
      await button('检查本机授权').click();
      await button('授权工程清单').click();
      await button('确认授权工程清单').click();
      await button('授权工程读写').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.headless-body').waitFor({ state: 'detached' });
      await button('核对账号授权').click();
      await button('连接 Cursor').click();
      await button('确认连接').click();
      await button('断开 Cursor').waitFor();
      const requests = await page.evaluate(() =>
        window.agentRequests.filter((entry) => entry.action === 'connect')
      );
      assert.equal(requests.length, 1);
      assert.equal(requests[0].scope.mode, 'account');
      assert.equal(requests[0].scope.workspaceId, 'test');
      assert.ok(requests[0].scope.generation);
      assert.equal(JSON.stringify(requests).includes('agentToken'), false);
    },
    false,
    false,
    { macMode: 'handoff' }
  ));

test('Mac 通用无界面配置必须确认，读取不泄露凭据，停用后保留原工程权限', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.waitForFunction(() => window.handoffLog.includes('loaded'));
      await button('Agent 连接').click();
      await page.locator('.agent-manual summary').click();
      await button('无界面 MCP').click();
      await button('检查本机授权').click();
      await button('授权工程清单').click();
      await button('确认授权工程清单').click();
      await button('生成通用 Agent 配置').click();
      await button('取消').click();
      assert.equal(
        await page.evaluate(() => window.grantLog.filter((args) => 'agentEnabled' in args).length),
        0
      );
      await button('生成通用 Agent 配置').click();
      await button('确认生成通用 Agent 配置').click();
      const issued = page.locator('.headless-agent-config pre');
      await button('复制通用 Agent 配置').waitFor();
      assert.equal(await issued.isVisible(), false);
      await page.locator('.headless-agent-config summary').click();
      await issued.waitFor();
      const config = JSON.parse(await issued.innerText()).mcpServers['lycheecut-headless'];
      assert.deepEqual(config.args, ['--stdio', '--headless']);
      assert.match(config.env.LYCHEECUT_MCP_TOKEN, /^[a-f0-9-]{36}$/);
      await button('检查本机授权').click();
      await issued.waitFor({ state: 'detached' });
      assert.ok(
        !(await page.locator('.headless-body').textContent()).includes(config.env.LYCHEECUT_MCP_TOKEN)
      );
      await button('停用通用 Agent').click();
      await button('确认停用通用 Agent').click();
      await button('生成通用 Agent 配置').waitFor();
      assert.ok(await button('授权工程读写').isVisible());
    },
    false,
    false,
    { macMode: 'handoff' }
  ));

test('Windows 可查看通用桌面 stdio 配置，不显示 Mac 专用无界面授权', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('Agent 连接').click();
      await page.locator('.agent-manual summary').click();
      assert.equal(await button('无界面 MCP').count(), 0);
      await button('桌面 MCP').click();
      const config = JSON.parse(await page.locator('.mcp-config-preview').innerText()).mcpServers.lycheecut;
      assert.deepEqual(config.args, ['--stdio', '--pair']);
      assert.ok(config.command);
      assert.equal(config.env, undefined);
      await page.keyboard.press('Escape');
      await page.locator('.mcp-config-preview').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.handled.includes('headless_access')), false);
    },
    true
  ));

test('Windows MCP 绑定真实帧数和脱敏选区，正文及历史开关关闭时拒绝相关请求', (t) =>
  exercise(
    t,
    async ({ page }) => {
      await page.waitForFunction(() => window.lastBinding?.selection?.clips?.length > 0);
      const binding = await page.evaluate(() => window.lastBinding);
      assert.equal(binding.selection.durationFrames, 300);
      assert.doesNotMatch(JSON.stringify(binding.selection), /fixture|这是开头|\.mp4/);
      const results = await page.evaluate(async () => [
        await window.mcpCall('get_project_status'),
        await window.mcpCall('read_script'),
        await window.mcpCall('get_operation_receipt', { operationId: crypto.randomUUID() }),
      ]);
      assert.equal(results[0].timelineEmpty, false);
      assert.deepEqual(results.slice(1), [{ code: 'permission_denied' }, { code: 'permission_denied' }]);
    },
    true,
    false,
    { limited: 'script' }
  ));

test('Windows MCP 只读安装偏好拒绝写请求，未触发素材导入', (t) =>
  exercise(
    t,
    async ({ page }) => {
      await page.waitForFunction(() => window.lastBinding?.selection?.clips?.length > 0);
      assert.deepEqual(
        await page.evaluate(() =>
          window.mcpCall('request_import_media', {
            operationId: crypto.randomUUID(),
            filePaths: ['/fixture/import.mp4'],
          })
        ),
        { code: 'permission_denied' }
      );
      assert.ok(await page.evaluate(() => !window.handled.includes('import_library_media_files')));
    },
    true,
    false,
    { limited: 'read' }
  ));

test('外部 MCP 上轨使用单光标，结束后停留，撤销后移除', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      const job = await page.evaluate(() =>
        window.mcpCall('request_import_media', {
          operationId: crypto.randomUUID(),
          filePaths: ['/fixture/import.mp4'],
        })
      );
      assert.ok(job.jobId, JSON.stringify(job));
      const layer = page.locator('.edit-cursor-layer[data-agent=MCP]');
      await layer.waitFor();
      assert.equal(
        await layer.locator('.cursor-status img').getAttribute('src', { timeout: 1500 }),
        '/lycheecut.png'
      );
      await page.locator('.edit-cursor-layer[data-parked=true]').waitFor();
      // 停留时状态条已隐藏，光标旁仍应有红底胶片图案。
      assert.ok(
        await layer.locator('canvas').evaluate((canvas) => {
          const ctx = canvas.getContext('2d');
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let offset = 0; offset < pixels.length; offset += 4) {
            if (
              pixels[offset] === 243 &&
              pixels[offset + 1] === 47 &&
              pixels[offset + 2] === 63 &&
              pixels[offset + 3] === 255
            )
              return true;
          }
          return false;
        })
      );
      assert.equal(await layer.getAttribute('data-cursors'), '1');
      assert.equal(
        await page.evaluate(
          () => window.handled.filter((name) => name === 'import_library_media_files').length
        ),
        1
      );
      await button('撤销').click();
      await layer.waitFor({ state: 'detached' });
    },
    true
  ));
test('MCP 字幕候选在真实应用前不出现光标，重复 operationId 不重复写入', (t) =>
  exercise(
    t,
    async ({ page }) => {
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      const proposed = await page.evaluate(async () => {
        const job = await window.mcpCall('preview_caption_style', {
          operationId: crypto.randomUUID(),
          style: { fontSize: 58 },
        });
        if (!job.jobId) return job;
        return window.mcpCall('get_job', { jobId: job.jobId });
      });
      assert.ok(proposed.candidateId, JSON.stringify(proposed));
      await page.locator('button:enabled').filter({ hasText: '应用字幕样式修改' }).first().waitFor();
      assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
      const response = await page.evaluate(async (candidateId) => {
        const args = { candidateId, operationId: crypto.randomUUID() };
        const first = await window.mcpCall('request_apply_edits', args);
        const again = await window.mcpCall('request_apply_edits', args);
        return { first, again };
      }, proposed.candidateId);
      assert.ok(response.first.jobId, JSON.stringify(response));
      assert.equal(response.again.jobId, response.first.jobId);
      await page.locator('.edit-cursor-layer[data-agent=MCP]').waitFor();
      await page.waitForFunction(() => window.savedDraft().editing.caption_style?.font_size === 58);
      assert.equal(
        await page.evaluate(() => window.handled.filter((name) => name === 'check_editor_revision').length),
        1
      );
    },
    true
  ));
test('禁用光标后应用和撤销仍完整，开启后切换时间线会清除动画', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await page.getByLabel('显示剪辑光标').uncheck();
    await page.keyboard.press('Escape');
    await button('文稿精剪').click();
    await page.getByLabel('选择第 1 句', { exact: true }).check();
    await button('剪掉选中').click();
    await button('应用删句').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 1);
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().editing.captions.length === 2);
    await button('工作区').click();
    await page.getByLabel('显示剪辑光标').check();
    await button('预览多光标动效').click();
    await button('跳过').waitFor();
    await button('+ 新时间线').click();
    await page.getByRole('tab', { name: '时间线 2', exact: true }).waitFor();
    assert.equal(await page.locator('.edit-cursor-layer').count(), 0);
  }));
test('多轨展开时自动收回，原来的点击和键盘操作继续可用', (t) =>
  exercise(t, async ({ page, button }) => {
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await button('工作区').click();
    await button('2×').click();
    await button('预览多光标动效').click();
    await page.locator('.edit-cursor-layer canvas').waitFor();
    await page.locator('.edit-cursor-layer').waitFor({ state: 'detached' });
    assert.ok(await button('撤销').isDisabled());
    await button('收起多轨').click();
    assert.ok(await page.getByLabel('简览播放头').isVisible());
  }));

// 同一工程含视频、派生原声、两段独立配乐和真实间隙。定位按实际渲染后的轨道宽度换算。
function timelineCase(t, action) {
  return exercise(
    t,
    async ({ page, button, open }) => {
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      if (await button('展开多轨').isVisible()) await button('展开多轨').click();
      const menu = page.locator('.timeline-context-popover');
      const cmd = (name) => page.getByRole('menuitem', { name, exact: true });
      const click = (name) => cmd(name).click();
      const right = async (el, fraction) => {
        const position =
          fraction === undefined
            ? undefined
            : {
                x: (await el.boundingBox()).width * fraction,
                y: Math.min((await el.boundingBox()).height - 6, 26),
              };
        await el.click({ button: 'right', position });
        await page.locator('[data-popup-layer]').first().waitFor();
      };
      const video = page.locator('.editor-track-row.video .editor-track-clip').first();
      const linked = page.locator('.editor-track-row.audio [data-track="v1"] .editor-track-clip').first();
      const lane = page.locator('.editor-track-row.audio [data-track="a1"]').first();
      const music = lane.locator('.editor-track-clip');
      const ruler = page.locator('.ruler-scale').first();
      const initial = await ruler.evaluate((el) => {
        const scroll = el.closest('.editor-time-scroll');
        const head = el.closest('.editor-ruler')?.querySelector('.track-label');
        return [el.getBoundingClientRect().width, scroll.clientWidth - head.getBoundingClientRect().width];
      });
      assert.ok(
        Math.abs(initial[0] - initial[1]) <= 1,
        '展开第一帧就要按可见区域适配时间线 ' + initial.join(' / ')
      );
      const esc = () => page.keyboard.press('Escape');
      const saved = () => page.evaluate(() => window.savedDraft().timeline);
      const writes = () =>
        page.evaluate(() => window.handled.filter((name) => name === 'save_editor_project').length);
      await action({
        page,
        button,
        open,
        menu,
        cmd,
        click,
        right,
        video,
        linked,
        lane,
        music,
        ruler,
        esc,
        saved,
        writes,
      });
    },
    false,
    true
  );
}
test('右键 · 鼠标和播放头分割分别命中第 210、60 帧，取消不写入', (t) =>
  timelineCase(t, async ({ page, button, menu, cmd, click, right, video, ruler, esc, writes }) => {
    const before = await writes();
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.2, y: 12 } });
    await page
      .locator('.editor-playback')
      .getByText(/00:00:02:00/)
      .first()
      .waitFor();
    await right(video, 0.7);
    assert.match(await cmd('在此处分割').innerText(), /00:00:07:00/);
    assert.match(await cmd('在播放头分割').innerText(), /00:00:02:00/);
    await esc();
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await writes(), before);
    await right(video, 0.7);
    await click('在播放头分割');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 60);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 300);
    await right(video, 0.7);
    await click('在此处分割');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 210);
  }));
test('右键 · 原声只静音，键盘删除受保护，分离重链沿用时间和音量，撤销可恢复', (t) =>
  timelineCase(t, async ({ page, button, cmd, click, right, linked, video, esc, saved, writes }) => {
    const before = await writes();
    await right(linked, 0.2);
    assert.equal(await cmd('移除画面和原声').count(), 0);
    await click('音画一起编辑');
    await click('移除画面和原声');
    await click('取消');
    await linked.focus();
    await page.keyboard.press('Delete');
    assert.equal(await writes(), before);
    await right(linked, 0.2);
    await click('仅静音本段原声');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].audioMuted === true);
    assert.equal((await saved()).clips[0].duration, 300);
    await right(linked, 0.2);
    await click('恢复本段声音');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].audioMuted);
    await right(linked, 0.2);
    await click('调整本段原声音量');
    await page.getByRole('spinbutton', { name: '片段增益' }).fill('-7');
    await click('应用音量');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].volume_db === -7);
    await right(linked, 0.2);
    await click('分离音频');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 4);
    const detached = (await saved()).clips.find((c) => c.detachedFrom === 'clip01');
    assert.deepEqual([detached.in, detached.duration, detached.start, detached.volume_db], [0, 300, 0, -7]);
    assert.equal(await linked.count(), 0);
    await right(video, 0.5);
    await click('重新链接音画');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.equal((await saved()).clips[0].volume_db, -7);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].audioDetached);
    await right(video, 0.4);
    await esc();
  }));
test('右键 · 片间空隙、尾部空白和淡变手柄按真实命中展示，闭合前有确认', (t) =>
  timelineCase(t, async ({ page, button, menu, cmd, click, right, lane, music, esc, writes }) => {
    const before = await writes();
    await right(music.first().locator('.clip-fade-handle.head'));
    assert.equal(await menu.getAttribute('aria-label'), '淡入手柄');
    assert.ok(await cmd('平滑').isEnabled());
    await esc();
    await right(lane, 0.8);
    assert.equal(await cmd('闭合此间隙').count(), 0);
    assert.equal(await cmd('闭合本轨全部间隙…').count(), 0);
    await page
      .locator('.preview-picture')
      .first()
      .click({ position: { x: 10, y: 10 } });
    await menu.waitFor({ state: 'hidden' });
    await right(lane, 0.3);
    assert.match(await cmd('闭合此间隙').innerText(), /2.00 秒/);
    await click('闭合此间隙');
    const dialog = page.getByRole('dialog', { name: '确认波纹操作' });
    await dialog.getByText('取消').click();
    assert.equal(await writes(), before);
    await right(lane, 0.3);
    await click('闭合此间隙');
    await dialog.getByText('确认闭合').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 60);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 120);
  }));
test('右键 · Shift 多选可确认归一化并一次撤销，点选区外换选，粘贴保留落点', (t) =>
  timelineCase(t, async ({ page, button, menu, cmd, click, right, video, lane, music, esc, saved }) => {
    await music.first().click({ position: { x: 60, y: 26 } });
    await music.last().click({ position: { x: 60, y: 26 }, modifiers: ['Shift'] });
    await right(music.first(), 0.5);
    assert.match(await menu.innerText(), /已选 2 段/);
    assert.equal(await cmd('在此处分割').count(), 0);
    await click('声音处理');
    await click('峰值归一化');
    await button('应用峰值归一化').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips.filter((c) => c.volume_db === 9).length === 2
    );
    assert.equal((await saved()).clips[0].volume_db, 0);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.every((c) => !c.volume_db));
    await right(video, 0.56);
    assert.doesNotMatch(await menu.innerText(), /已选 2 段/);
    await esc();
    await right(music.first(), 0.5);
    await click('片段编辑');
    await click('复制片段');
    await right(lane, 0.7);
    await click('粘贴到此处');
    await page.waitForFunction(() =>
      window.savedDraft().timeline.clips.some((c) => c.track === 'a1' && c.start === 210 && c.duration === 60)
    );
  }));
test('右键 · 键盘打开与关闭、窄窗避让，选段送入 AI 前没有写入或模型请求', (t) =>
  timelineCase(t, async ({ page, menu, click, right, video, esc, writes }) => {
    const before = await writes();
    await video.focus();
    await page.keyboard.press('Shift+F10');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await menu.getByText('构图与运动', { exact: true }).waitFor();
    await page.keyboard.press('ArrowLeft');
    await esc();
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await video.evaluate((el) => el === document.activeElement));
    await page.setViewportSize({ width: 850, height: 720 });
    await page.waitForFunction(
      () =>
        document.querySelector('.editor-track-row.video .editor-track-clip').getBoundingClientRect().right <=
        window.innerWidth
    );
    await right(video, 0.93);
    const bounds = await menu.boundingBox();
    assert.ok(
      bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 850 && bounds.y + bounds.height <= 720
    );
    await click('AI 剪辑');
    await click('对这段提要求');
    const card = page.locator('.local-edit-intent');
    await card.waitFor();
    assert.match(await card.innerText(), /已选 1 段/);
    assert.equal(await writes(), before);
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
  }));
test('右键 · 轨头改名、锁轨与录音取消，未点击开始不请求麦克风', (t) =>
  timelineCase(t, async ({ page, menu, cmd, click, right, music, esc, writes }) => {
    const audio = page.locator('.editor-track-row.audio:has([data-track="a1"]) .track-label').first();
    const linked = page.locator('.editor-track-row.audio:has([data-track="v1"]) .track-label').first();
    await right(linked);
    assert.equal(await cmd('删除空轨道').count(), 0);
    await esc();
    await right(audio);
    await click('重命名轨道…');
    const form = page.locator('.track-settings');
    await form.getByLabel('轨道名称').fill('片头音乐');
    await form.getByText('保存', { exact: true }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].name === '片头音乐');
    await right(audio);
    await click('锁定轨道');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].locked);
    await right(music.first(), 0.43);
    assert.ok(await cmd('移除音频').isDisabled());
    assert.match(await menu.innerText(), /解锁/);
    await esc();
    await right(audio);
    await click('解锁轨道');
    await page.waitForFunction(() => !window.savedDraft().timeline.tracks[1].locked);
    const before = await writes();
    await right(audio);
    await click('录旁白…');
    await page.getByText('麦克风未开启', { exact: true }).waitFor();
    await page.locator('dialog[open]').getByText('取消', { exact: true }).click();
    assert.equal(await writes(), before);
  }));
test('右键 · 素材库定位和声音检查器打开对应分组，音乐卡点预选当前片段', (t) =>
  timelineCase(t, async ({ page, click, right, video, linked, music, writes }) => {
    const before = await writes();
    await right(video, 0.44);
    await click('在素材库中定位');
    await page.locator('.media-library-item[data-selected=true][aria-label="片头.mp4"]').waitFor();
    await right(linked, 0.44);
    await click('声音处理');
    await click('三段均衡…');
    await page.locator('.clip-fold[aria-label="三段均衡"][aria-expanded=true]').waitFor();
    await right(music.last(), 0.56);
    await click('音乐卡点…');
    await page
      .locator('[data-popup-layer]')
      .getByText(/00:00:04:00/)
      .first()
      .waitFor();
    assert.equal(await writes(), before);
  }));

test('右键 · 场景候选只切勾选位置，同源剪点可合并，保时长替换保留位置', (t) =>
  timelineCase(t, async ({ page, button, cmd, click, right, video, saved, writes }) => {
    const before = await writes();
    await right(video, 0.5);
    await click('按场景切分');
    await cmd('确认切分 2 处').waitFor();
    await click('00:00:03:00');
    assert.equal(await writes(), before);
    await click('确认切分 1 处');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 180);
    const second = page.locator('.editor-track-row.video .editor-track-clip').nth(1);
    await second.click({ position: { x: 30, y: 26 }, modifiers: ['Meta'] });
    await right(video, 0.4);
    await click('片段编辑');
    await click('合并相邻片段');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 300);
    await right(video, 0.48);
    await click('片段编辑');
    await click('保时长替换');
    await click('镜头二.mp4');
    await click('确认替换');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].asset === 'asset_spare');
    assert.deepEqual(
      (await saved()).clips.slice(0, 1).map((clip) => [clip.start, clip.in, clip.duration]),
      [[0, 0, 300]]
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].asset === 'asset_test');
  }));
test('右键 · 在标尺设置入出点并进入导出选区，不直接导出', (t) =>
  timelineCase(t, async ({ page, click, right, ruler, cmd }) => {
    await right(ruler, 0.2);
    await click('设为入点');
    await page.waitForFunction(() => window.savedDraft().timeline.inFrame === 60);
    await right(ruler, 0.7);
    await click('设为出点');
    await page.waitForFunction(() => window.savedDraft().timeline.outFrame === 211);
    await right(ruler, 0.3);
    await cmd('导出选区…').waitFor();
    await click('导出选区…');
    await page.getByRole('group', { name: '本次导出' }).waitFor();
    assert.ok(await page.getByText('导出所选版本', { exact: true }).first().isVisible());
  }));
test('右键 · 独立音轨的 AI 调音只传当前片段，确认后一次写入并可撤销', (t) =>
  timelineCase(t, async ({ page, button, click, right, music, writes, saved }) => {
    const before = await writes();
    await right(music.last(), 0.5);
    await click('AI 剪辑');
    await click('AI 优化声音');
    const card = page.locator('.local-edit-intent');
    await card.waitFor();
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
    await button('发送剪辑要求').click();
    await page.locator('.local-edit-candidate').waitFor();
    const snapshot = await page.evaluate(() => window.lastSelection);
    assert.deepEqual([snapshot.clips.length, snapshot.captions.length, snapshot.assets.length], [1, 0, 1]);
    assert.doesNotMatch(JSON.stringify(snapshot), /fixture|clip01|asset_test|music1|片头\.mp4/);
    assert.equal(await writes(), before);
    await button('应用选中').click();
    await button('确认').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === -4);
    assert.deepEqual(
      (await saved()).clips.map((clip) => clip.volume_db),
      [0, 0, -4]
    );
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'complete_llm_edit').length),
      1
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === 0);
  }));
test('右键 · 原声的画面移除需二次确认，撤销后保留独立配乐和原声', (t) =>
  timelineCase(t, async ({ page, button, click, right, linked, music, video }) => {
    await right(linked, 0.42);
    await click('音画一起编辑');
    await click('移除画面和原声');
    await click('确认移除画面和原声');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 2);
    assert.equal(await music.count(), 2);
    assert.equal(await video.count(), 0);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.ok(await linked.isVisible());
    assert.ok(await video.isVisible());
  }));
test('右键 · 批量闭合显示移动和保留轨道，撤销后可单独粘贴音频属性', (t) =>
  timelineCase(t, async ({ page, button, click, right, lane, music, menu, saved }) => {
    await right(lane, 0.3);
    await click('闭合本轨全部间隙…');
    const summary = await menu.innerText();
    assert.match(summary, /向前移动 · 音频 1/);
    assert.match(summary, /位置不变 · 视频 1/);
    await click('确认闭合全部间隙');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 60);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 120);
    await right(music.first(), 0.4);
    await click('片段音量');
    await page.getByRole('spinbutton', { name: '片段增益' }).fill('-8');
    await click('应用音量');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].volume_db === -8);
    await right(music.first(), 0.6);
    await click('复制与粘贴属性');
    await click('复制音频属性');
    await right(music.last(), 0.6);
    await click('复制与粘贴属性');
    await click('粘贴音频属性');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === -8);
    assert.deepEqual(
      (await saved()).clips.map((c) => [c.start, c.volume_db]),
      [
        [0, 0],
        [0, -8],
        [120, -8],
      ]
    );
  }));
test('右键 · 分离原声与轨道外观保存重开后仍可重链，切换时间线清掉旧菜单', (t) =>
  timelineCase(t, async ({ page, button, open, click, right, linked, video, menu, saved }) => {
    const audio = page.locator('.editor-track-row.audio:has([data-track="a1"]) .track-label').first();
    await right(audio);
    await click('轨道高度与色标…');
    const form = page.locator('.track-settings');
    await form.getByRole('spinbutton').fill('86');
    await button('绿色').click();
    await form.getByText('保存', { exact: true }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].height === 86);
    await right(linked, 0.34);
    await click('分离音频');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 4);
    await open();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await video.waitFor();
    assert.equal((await saved()).tracks[1].height, 86);
    assert.equal(await linked.count(), 0);
    await right(video, 0.42);
    await click('重新链接音画');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.ok(await linked.isVisible());
    await right(video, 0.56);
    await button('+ 新时间线').click();
    await menu.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '时间线 2', exact: true }).waitFor();
  }));

// 验证时间线指针捕获、跨层选区和精剪操作。真实交互通过工作区，媒体桥仍在本进程模拟。
test('精剪 · 框选保留选区并整体拖动，编组、逐帧微调和撤销分别独立', (t) =>
  timelineCase(t, async ({ page, button, lane, music, saved, writes }) => {
    const l = await lane.boundingBox();
    const pt = (f, y) => page.mouse.move(l.x + l.width * f, l.y + y, { steps: 6 });
    const before = await writes();
    await pt(0.73, 34);
    await page.mouse.down();
    await pt(0.068, 8);
    assert.equal(await page.locator('.timeline-marquee').count(), 1);
    assert.equal(await lane.locator('.selected').count(), 2);
    await page.mouse.up();
    assert.equal(await writes(), before);
    await pt(0.13, 29);
    await page.mouse.down();
    await pt(0.23, 29);
    await page.mouse.up();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].start === 30);
    assert.deepEqual(
      (await saved()).clips.map((c) => c.start),
      [0, 30, 150]
    );
    await music.first().focus();
    await page.keyboard.press('Control+g');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].groupId);
    const clips = (await saved()).clips;
    assert.equal(clips[1].groupId, clips[2].groupId);
    await music.last().click({ position: { x: 40, y: 26 } });
    await page.keyboard.press('Alt+ArrowRight');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].start === 31);
    assert.equal((await saved()).clips[2].start, 151);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 150);
    await music.first().focus();
    await page.keyboard.press('Control+Shift+G');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[1].groupId);
    assert.equal((await saved()).clips[2].groupId, undefined);
  }));
test('复合片段转为子序列后能撤销、重做和独立编辑，返回后保留改动', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('转为子序列 开场').click();
      await page.waitForFunction(() => window.savedDraft().timeline.nested?.length === 1);
      const snapshot = await page.evaluate(() => window.savedDraft());
      assert.equal(snapshot.timeline.clips.length, 0);
      const sourceId = snapshot.timeline.nested[0].sourceId;
      const child = snapshot.timeline_book.tabs.find((tab) => tab.id === sourceId);
      assert.equal(child.draft.timeline.clips.length, 2);
      assert.equal(child.draft.subtitles, false);
      assert.ok(child.draft.timeline.clips.every((clip) => !clip.compoundId));
      await button('撤销').click();
      await page.waitForFunction(
        () => window.savedDraft().timeline.clips.length === 2 && !window.savedDraft().timeline_book
      );
      await button('重做').click();
      await button('进入子序列 开场').click();
      await page.getByRole('tab', { name: '开场', selected: true }).waitFor();
      await button('重命名时间线').click();
      await page.getByLabel('时间线名称', { exact: true }).fill('开场 · 第二版');
      await button('确定').click();
      await button('返回父时间线 主剪辑').click();
      await button('进入子序列 开场 · 第二版').waitFor();
      await button('撤销').click();
      await page.waitForFunction(
        () =>
          window.savedDraft().timeline.clips.length === 2 &&
          window.savedDraft().timeline_book?.tabs[1].name === '开场 · 第二版'
      );
    },
    false,
    false,
    { compound: true }
  ));
test('精剪 · 跨轨复合片段折叠、展开、保存重开和拆开保留素材及时间', (t) =>
  timelineCase(t, async ({ page, button, open, right, click, music, video, saved }) => {
    const old = await saved();
    await music.first().click({ position: { x: 40, y: 26 } });
    await video.click({ position: { x: 140, y: 26 }, modifiers: ['Meta'] });
    await right(video, 0.7);
    await click('创建复合片段');
    await page.getByLabel('复合片段名称').fill('开头画面与配乐');
    await click('确认创建复合片段');
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].compoundId);
    const strip = page.locator('.compound-strip').first();
    await strip.waitFor();
    assert.match(await strip.innerText(), /开头画面与配乐/);
    assert.equal(await video.count(), 0);
    await strip.dblclick();
    await video.waitFor();
    assert.equal(await music.count(), 2);
    await button('收起开头画面与配乐').click();
    assert.equal(await video.count(), 0);
    await open();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await strip.waitFor();
    await right(strip, 0.48);
    await click('拆开复合片段');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].compoundId);
    assert.deepEqual((await saved()).clips, old.clips);
  }));
test('精剪 · Q/W 修剪只在确认后写入，保留选区并移动相应字幕', (t) =>
  timelineCase(t, async ({ page, button, ruler, video, saved, writes }) => {
    const ready = () => page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const seek = async (f, code) => {
      await ready();
      await ruler.click({ position: { x: (await ruler.boundingBox()).width * f, y: 10 } });
      await page.locator('.editor-playback').getByText(code).first().waitFor();
      // 时码会先显示目标帧。播放器确认定位后，Q/W 才能作用于真实播放头。
      await page.locator('.editor-playhead:not(.pending)').first().waitFor();
      await ready();
    };
    const before = await writes();
    await video.click({ position: { x: 120, y: 25 } });
    await seek(0.08, /00:00:00:24/);
    await page.keyboard.press('q');
    const dialog = page.getByRole('dialog', { name: '确认波纹操作' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /波纹修剪片头/);
    await page.keyboard.press('Escape');
    assert.equal(await writes(), before);
    await video.focus();
    await page.keyboard.press('q');
    await button('确认修剪').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 276);
    const cut = (await saved()).clips[0];
    assert.deepEqual([cut.id, cut.start, cut.in], ['clip01', 0, 24]);
    assert.equal(
      await page.evaluate(() => Math.round(window.savedDraft().editing.captions[0].start * 30)),
      6
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 300);
    await video.click({ position: { x: 120, y: 25 } });
    await seek(0.8, /00:00:08:00/);
    await page.keyboard.press('w');
    await button('确认修剪').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 240);
    assert.equal((await saved()).clips[0].in, 0);
  }));
test('精剪 · 展开原声后独立拖动片头，重新对齐并重链不改画面', (t) =>
  timelineCase(t, async ({ page, right, click, cmd, ruler, video, saved }) => {
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.22, y: 10 } });
    await right(video, 0.48);
    await click('展开音频 · J/L 剪辑');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.some((c) => c.splitLinked));
    const id = (await saved()).clips.find((c) => c.splitLinked).id;
    const sound = page.locator('.editor-track-row [data-motion-clip="' + id + '"]').first();
    await sound.scrollIntoViewIfNeeded();
    const rect = await sound.locator('.clip-trim.left').boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + 12);
    await page.mouse.down();
    await page.mouse.move(rect.x + 85, rect.y + 12, { steps: 9 });
    await page.mouse.up();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.find((c) => c.splitLinked).start > 0);
    const clips = (await saved()).clips;
    assert.deepEqual([clips[0].in, clips[0].start, clips[0].duration], [0, 0, 300]);
    await right(sound, 0.61);
    assert.ok(await cmd('重新链接音画').isDisabled());
    await click('将原声对齐画面');
    await click('确认对齐原声');
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips.find((c) => c.splitLinked).duration === 300
    );
    await right(sound, 0.61);
    await click('重新链接音画');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.equal((await saved()).clips[0].audioDetached, undefined);
  }));
test('精剪 · 滑移预览与独立配乐的恒定变速分别可撤销', (t) =>
  timelineCase(t, async ({ page, button, music, right, click, saved, writes }) => {
    const before = await writes();
    await right(music.first(), 0.4);
    await click('精确修剪');
    await page.getByLabel('修剪帧数').fill('12');
    assert.equal(await writes(), before);
    await button('应用修剪').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].in === 12);
    assert.deepEqual(
      (await saved()).clips.slice(1).map((c) => [c.start, c.duration]),
      [
        [0, 60],
        [120, 60],
      ]
    );
    await right(music.first(), 0.6);
    await click('变速与倒放…');
    await page.getByLabel('恒定倍率').fill('2');
    await button('应用变速').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].duration === 30);
    const clip = (await saved()).clips[1];
    assert.deepEqual([clip.sourceDuration, clip.in], [60, 12]);
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[1].duration === 60);
    assert.equal((await saved()).clips[1].in, 12);
  }));
test('精剪 · 播放头添加缩放关键帧，曲线参数与数值写入同一片段', (t) =>
  timelineCase(t, async ({ page, button, video, right, click, ruler, saved }) => {
    await right(video, 0.3);
    await click('关键帧与曲线…');
    await button('添加关键帧').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[0].effects?.keyframes);
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.5, y: 10 } });
    await button('添加关键帧').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale.length === 2
    );
    const scale = page.getByLabel('缩放（%）', { exact: true });
    await scale.fill('142');
    await scale.press('Enter');
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[1].value === 142
    );
    await button('上一个关键帧').click();
    await button('贝塞尔').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[0].curve === 'bezier'
    );
    const points = (await saved()).clips[0].effects.keyframes.scale;
    assert.deepEqual(
      points.map((p) => [p.frame, p.value]),
      [
        [0, 100],
        [150, 142],
      ]
    );
    assert.equal(await video.locator('.timeline-key').count(), 2);
    const first = page.locator('.keyframe-handle').first();
    await first.scrollIntoViewIfNeeded();
    const box = await first.boundingBox();
    const drag = async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 16, box.y + box.height / 2 - 22, { steps: 8 });
    };
    await drag();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual((await saved()).clips[0].effects.keyframes.scale[0].ease, points[0].ease);
    await drag();
    await page.mouse.up();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[0].ease[1] > 0.1
    );
    await button('撤销').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects.keyframes.scale[0].ease[1] === 0.1
    );
  }));
test('精剪 · 新建调整层可取消，保存、开关和撤销不改原视频属性', (t) =>
  timelineCase(t, async ({ page, button, saved, writes }) => {
    const before = await writes(),
      original = await saved();
    const show = async () => {
      await button('添加轨道').click();
      await button('添加调整图层').click();
    };
    await show();
    await page.getByLabel('图层名称').fill('取消稿');
    await page.keyboard.press('Escape');
    assert.equal(await writes(), before);
    await show();
    const panel = page.getByRole('dialog', { name: '新建调整图层' });
    await panel.getByLabel('图层名称').fill('傍晚');
    await panel.getByLabel('时长（帧）').fill('120');
    await panel.getByLabel('曝光数值').fill('0.5');
    await panel.getByLabel('曝光数值').press('Tab');
    await button('保存图层').click();
    await page.waitForFunction(() => window.savedDraft().timeline.adjustments?.length === 1);
    const current = await saved();
    assert.deepEqual(current.clips, original.clips);
    assert.equal(current.adjustments[0].effects.exposure, 0.5);
    assert.equal(current.adjustments[0].duration, 120);
    await page
      .getByRole('button', { name: /编辑调整图层 傍晚/ })
      .first()
      .click();
    await page.locator('label.ui-switch').filter({ hasText: '启用图层' }).click();
    await button('保存图层').click();
    await page.waitForFunction(() => window.savedDraft().timeline.adjustments[0].disabled);
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.adjustments[0].disabled);
  }));

// 音频面板的真实点击、播放头位置、历史写入和封装后的原生命令，音频测量数字由测试桥注入。
test('混音 · 播放头驱动左右声道，主输出与指定音轨分别导出，取消不写工程', (t) =>
  timelineCase(t, async ({ page, button, ruler, esc, writes }) => {
    const before = await writes();
    await button('调音台').click();
    const meter = page.getByRole('meter', { name: '主输出 L 电平' });
    await meter.waitFor();
    const value = Number(await meter.getAttribute('aria-valuenow'));
    assert.ok(Math.abs(value - 20 * Math.log10(0.6)) < 0.01);
    const mixer = page.locator('.audio-mixer');
    const frame = await mixer.boundingBox(),
      preview = await page.locator('.preview-picture').first().boundingBox();
    assert.ok(frame.x >= preview.x + preview.width - 1);
    await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.6, y: 10 } });
    await page.waitForFunction(
      () => Number(document.querySelector('[aria-label="主输出 L 电平"]')?.getAttribute('aria-valuenow')) > 1
    );
    assert.equal(await page.evaluate(() => window.audioCalls.length), 1);
    await page.evaluate(() => {
      window.cancelWave = true;
    });
    await button('主输出 导出 WAV').click();
    await mixer.getByText('已取消导出', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.cancelWave = false;
    });
    await button('选择通道 A2 音频 1').click();
    await button('A2 音频 1 导出 WAV').click();
    await mixer.getByText(/音频 1 WAV 已导出/).waitFor();
    const calls = await page.evaluate(() => window.audioCalls);
    assert.deepEqual(
      calls.filter((c) => c.mode === 'export').map((c) => c.trackId),
      [null, 'a1']
    );
    assert.equal(calls[0].workspaceId, 'test');
    assert.doesNotMatch(JSON.stringify(calls), /fixture|片头\.mp4|配乐\.wav|这是开头|asset_spare/);
    assert.equal(await writes(), before);
    await esc();
    await mixer.waitFor({ state: 'hidden' });
  }));
test('混音 · 轨头打开对应通道，声像、增益、压缩器和总线可以撤销及重开', (t) =>
  timelineCase(t, async ({ page, button, open, click, right, saved }) => {
    const header = page.locator('.editor-track-row.audio:has([data-track="a1"]) .track-label').first();
    await right(header);
    await click('在调音台中打开');
    const panel = page.locator('.audio-mixer');
    await panel.waitFor();
    const change = async (label, value) => {
      const input = page.getByLabel(label, { exact: true });
      await input.fill(value);
      await input.press('Enter');
    };
    await change('A2 音频 1 声像数值', '-35');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].pan === -35);
    await change('A2 音频 1 增益数值', '-5.5');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].gainDb === -5.5);
    await panel.locator('label.ui-switch').filter({ hasText: '压缩器' }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].compressor?.ratio === 3);
    await button('选择通道 主输出').click();
    await change('主输出 增益数值', '-3');
    await page.waitForFunction(() => window.savedDraft().timeline.master?.gainDb === -3);
    await button('主输出 静音').click();
    await page.waitForFunction(() => window.savedDraft().timeline.master?.muted);
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.master?.muted);
    assert.equal((await saved()).master.gainDb, -3);
    await button('关闭调音台').click();
    await open();
    await button('调音台').click();
    assert.equal(await page.getByLabel('A2 音频 1 声像数值', { exact: true }).inputValue(), '-35');
    assert.equal(await page.getByLabel('主输出 增益数值', { exact: true }).inputValue(), '-3');
  }));
test('混音 · 窄窗控制不溢出，关闭会取消旧测量，再开使用新结果', (t) =>
  timelineCase(t, async ({ page, button, writes }) => {
    const before = await writes();
    await page.setViewportSize({ width: 850, height: 720 });
    await page.evaluate(() => {
      window.deferAudio = true;
    });
    await button('调音台').click();
    await page.waitForFunction(() => window.audioCalls.length === 1);
    const box = await page.locator('.audio-mixer').boundingBox();
    const timeline = await page.locator('.studio-timeline').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 850 && box.y + box.height <= timeline.y + 1);
    await button('关闭调音台').click();
    await page.waitForFunction(() => window.handled.includes('cancel_audio_workbench'));
    await page.evaluate(() => {
      window.deferAudio = false;
    });
    await button('调音台').click();
    await page.getByRole('meter', { name: '主输出 R 电平' }).waitFor();
    assert.equal(await page.evaluate(() => new Set(window.audioCalls.map((r) => r.id)).size), 2);
    assert.equal(await writes(), before);
  }));
test('混音 · 参数均衡、降噪排序、总线分轨、自动化和主输出响度共用工程快照', (t) =>
  timelineCase(t, async ({ page, button, open }) => {
    await button('调音台').click();
    const panel = page.locator('.audio-mixer');
    const tab = (name) => panel.getByRole('tab', { name, exact: true }).click();
    async function change(label, value) {
      const input = panel.getByLabel(label, { exact: true });
      await input.fill(value);
      await input.press('Enter');
    }
    await button('选择通道 A2 音频 1').click();
    await change('A2 音频 1 频谱降噪数值', '28');
    await button('上移去混响').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.tracks[1].processorOrder?.[0] === 'dereverb'
    );
    await button('旁通频谱降噪').click();
    await page.waitForFunction(() =>
      window.savedDraft().timeline.tracks[1].disabledProcessors?.includes('noiseReduction')
    );
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.tracks[1].disabledProcessors?.length);
    await tab('均衡');
    await change('均衡 增益数值', '-4');
    await page.waitForFunction(
      () => window.savedDraft().timeline.tracks[1].equalizer?.bands[0].gainDb === -4
    );
    await tab('自动化');
    await button('写入关键帧').click();
    await change('A2 音频 1 自动化增益数值', '-5');
    await page.waitForFunction(() => window.savedDraft().timeline.tracks[1].mixAutomation?.[0].gainDb === -5);
    await tab('路由');
    await panel.getByLabel('总线名称').fill('环境');
    await button('创建总线').click();
    await page.waitForFunction(() => window.savedDraft().timeline.master?.buses?.length === 1);
    const bus = await page.evaluate(() => window.savedDraft().timeline.master.buses[0]);
    await button('B1 环境 导出 WAV').click();
    await page.waitForFunction(() => window.audioCalls.at(-1).mode === 'export');
    const snapshot = await page.evaluate(() => window.audioCalls.at(-1));
    assert.equal(snapshot.trackId, bus.id);
    assert.equal(snapshot.timeline.tracks[1].busId, bus.id);
    assert.equal(snapshot.timeline.tracks[1].noiseReduction, 28);
    assert.equal(snapshot.timeline.tracks[1].equalizer.bands[0].gainDb, -4);
    await tab('响度');
    await panel.getByText(/-19.5/).waitFor();
    await button('关闭调音台').click();
    await open();
    await button('调音台').click();
    await button('选择通道 B1 环境').click();
    await tab('路由');
    await button('删除总线').click();
    const confirmation = page.getByRole('alertdialog', { name: '请确认' });
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.tracks[1].busId), bus.id);
    await button('删除总线').click();
    await confirmation.getByRole('button', { name: '确认', exact: true }).click();
    await page.waitForFunction(
      () =>
        !window.savedDraft().timeline.master?.buses?.length && !window.savedDraft().timeline.tracks[1].busId
    );
  }));
test('混音 · 多段 LUFS 匹配先保护真峰，调整目标不重测，确认后一次撤销', (t) =>
  timelineCase(t, async ({ page, button, music, right, click, menu, saved, writes }) => {
    const before = await writes();
    await music.first().click({ position: { x: 75, y: 26 } });
    await music.last().click({ position: { x: 75, y: 26 }, modifiers: ['Shift'] });
    await right(music.first(), 0.45);
    await click('声音处理');
    await click('响度匹配');
    await button('确认调整 2 段').waitFor();
    assert.match(await menu.innerText(), /真峰保护/);
    await page.getByLabel('目标响度（LUFS）', { exact: true }).fill('-15');
    await page.getByLabel('真峰上限（dBTP）', { exact: true }).fill('-2');
    assert.equal(await writes(), before);
    const requests = await page.evaluate(() => window.audioCalls);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].clipIds, ['music0', 'music1']);
    assert.deepEqual(Object.keys(requests[0].assets), ['asset_music']);
    await button('确认调整 2 段').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].volume_db === -3);
    assert.deepEqual(
      (await saved()).clips.map((c) => c.volume_db),
      [0, 7, -3]
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips.every((c) => !c.volume_db));
  }));
test('混音 · 波形同步必须主动分析，确认仅移动所选音频，可取消和撤销', (t) =>
  timelineCase(t, async ({ page, button, menu, music, right, click, writes, saved }) => {
    const before = await writes();
    await right(music.last(), 0.45);
    await click('按波形同步');
    assert.equal(await page.evaluate(() => window.audioCalls.length), 0);
    await button('分析波形').click();
    await button('确认移动').waitFor();
    assert.match(await menu.innerText(), /\+90 帧/);
    assert.equal(await writes(), before);
    assert.deepEqual(await page.evaluate(() => window.audioCalls[0].clipIds), ['clip01', 'music1']);
    await button('确认移动').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 90);
    assert.deepEqual(
      (await saved()).clips.map((c) => [c.start, c.in, c.duration]),
      [
        [0, 0, 300],
        [0, 0, 60],
        [90, 120, 60],
      ]
    );
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.clips[2].start === 120);
  }));
test('混音 · 联动原声分成人声与背景声，原画面不重复发声，重开后可合并', (t) =>
  timelineCase(t, async ({ page, button, open, click, right, linked, video, saved, writes }) => {
    const before = await writes();
    await right(linked, 0.43);
    await click('人声分离');
    await click('取消');
    assert.equal(await writes(), before);
    await right(video, 0.43);
    await click('人声分离');
    await click('确认分离');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.filter((c) => c.stem).length === 2);
    const result = await saved(),
      stems = result.clips.filter((c) => c.stem);
    assert.equal(result.clips[0].audioDetached, true);
    assert.deepEqual(
      stems.map((c) => [c.stem, c.asset, c.start, c.duration]),
      [
        ['voice', 'asset_test', 0, 300],
        ['background', 'asset_test', 0, 300],
      ]
    );
    assert.notEqual(stems[0].track, stems[1].track);
    assert.equal(stems[1].stemPair, stems[0].stemPair);
    assert.ok(stems[0].stemPair);
    assert.equal(await linked.count(), 0);
    await open();
    if (await button('展开多轨').isVisible()) await button('展开多轨').click();
    await right(video, 0.47);
    await click('合并人声与背景声');
    await click('确认合并声部');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 3);
    assert.ok(await linked.isVisible());
    assert.equal((await saved()).clips[0].audioDetached, undefined);
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
  }));
test('镜头导航 · 桌面保留大图、时长与文件名，折叠不改工程', (t) =>
  timelineCase(t, async ({ page, button, writes }) => {
    const before = await writes();
    const rail = page.getByRole('complementary', { name: '镜头导航' });
    const shot = page.locator('.canvas-shot').first();
    const thumbnail = shot.locator('.shot-image');
    const title = shot.locator('.shot-caption');
    await shot.locator('.shot-image img').waitFor();
    assert.equal(await shot.locator('img').evaluate((image) => image.naturalWidth), 448);
    assert.match(await title.innerText(), /片头\.mp4/);
    assert.match(await title.innerText(), /00:10/);
    for (const width of [1360, 1100, 1720]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForFunction((w) => window.innerWidth === w, width);
      const bounds = await rail.boundingBox(),
        picture = await thumbnail.boundingBox(),
        caption = await title.boundingBox();
      const preview = await page.locator('.preview-picture').first().boundingBox();
      assert.ok(bounds.width >= 200 && bounds.width <= 252);
      assert.ok(picture.width >= 130 && picture.y + picture.height <= caption.y);
      assert.ok(bounds.x + bounds.width <= preview.x);
    }
    await button('收起镜头导航').click();
    assert.ok((await rail.boundingBox()).width < 70);
    assert.equal(await shot.isVisible(), false);
    assert.ok(await button('素材').isVisible());
    assert.ok(await button('审片').isVisible());
    await button('展开镜头导航').press('Enter');
    await shot.waitFor();
    await button('素材').click();
    await button('收起素材栏').click();
    await shot.waitFor();
    assert.equal(await writes(), before);
  }));
test('镜头导航 · 多镜头滚动定位、双主题轨道和简览保留同一播放位置', (t) =>
  timelineCase(t, async ({ page, button, video, right, click, writes }) => {
    await right(video, 0.36);
    await click('按场景切分');
    await click('确认切分 2 处');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 5);
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const before = await writes();
    const last = page.locator('.canvas-shot').last();
    await last.click();
    await page.waitForFunction(
      () => document.querySelector('.canvas-shot:last-child')?.getAttribute('aria-current') === 'true'
    );
    assert.match(await page.locator('.editor-playback').innerText(), /00:00:06:00/);
    for (const theme of ['切换浅色', '切换深色']) {
      const colors = await page.evaluate(() =>
        ['video', 'audio', 'captions'].map((kind) => {
          const node = document.querySelector('.editor-track-row.' + kind + ' .editor-track-clip');
          const style = getComputedStyle(node);
          const lum = (value) =>
            value
              .match(/[0-9.]+/g)
              .slice(0, 3)
              .map(Number)
              .map((x) => x / 255)
              .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
              .reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
          const a = lum(style.color),
            b = lum(style.backgroundColor);
          return {
            color: style.backgroundColor,
            contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          };
        })
      );
      assert.equal(new Set(colors.map((s) => s.color)).size, 3);
      assert.ok(
        colors.every((s) => s.contrast > 4.5),
        JSON.stringify(colors)
      );
      await button(theme).click();
    }
    await button('收起多轨').click();
    const picture = await page.locator('.overview-video').boundingBox(),
      wave = await page.locator('.overview-audio').boundingBox();
    assert.ok(picture.y + picture.height <= wave.y);
    assert.equal(await page.getByLabel('简览播放头').inputValue(), '180');
    assert.equal(await writes(), before);
  }));

// 固定栏、时间线和监视器共用同一份工程；改变布局只影响显示。
test('工作台 · 打开工程默认多轨，窄窗优先预览，按需展开左右栏', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const video = page.locator('.preview-picture iframe');
    const src = await video.getAttribute('src');
    await button('收起多轨').waitFor();
    await page.locator('.studio-tracks').waitFor();
    const rail = page.locator('.canvas-rail'),
      inspector = page.locator('.camera-palette');
    const requests = await page.evaluate(() => window.handled.filter((x) => x === 'start_render').length);
    const check = async (width, height) => {
      await page.setViewportSize({ width, height });
      // CSS 会先隐藏侧栏，等工作区收到尺寸变化并同步预览边距后再量布局。
      const sidebars = width > 980;
      await page.locator(`.studio-editor[data-rail="${sidebars}"][data-palette="${sidebars}"]`).waitFor();
      await rail.waitFor({ state: width <= 980 ? 'hidden' : 'visible' });
      await inspector.waitFor({ state: width <= 980 ? 'hidden' : 'visible' });
      const layout = await page.evaluate(() => {
        const size = (s) => document.querySelector(s).getBoundingClientRect();
        const viewer = size('.workbench-preview'),
          screen = size('.preview-picture'),
          transport = size('.editor-playback'),
          tracks = size('.studio-timeline');
        return {
          width: viewer.width,
          viewerBottom: viewer.bottom,
          pictureBottom: screen.bottom,
          toolsTop: transport.top,
          tracks: tracks.top,
          overflow: [
            '.studio-editor',
            '.workbench-toolbar',
            '.editor-playback',
            '.editor-time-tools',
            '.timeline-edit-tools',
          ].map((s) => {
            const el = document.querySelector(s);
            return el.scrollWidth - el.clientWidth;
          }),
        };
      });
      assert.ok(
        layout.overflow.every((x) => x <= 1),
        width + ' 溢出 ' + JSON.stringify(layout)
      );
      assert.ok(layout.pictureBottom <= layout.toolsTop + 1 && layout.viewerBottom <= layout.tracks);
      if (width <= 980) assert.ok(layout.width >= width - 2);
      else {
        const l = await rail.boundingBox(),
          r = await inspector.boundingBox();
        assert.ok(Math.abs(l.y - r.y) <= 1 && Math.abs(l.height - r.height) <= 1);
      }
    };
    for (const width of [1440, 1180, 981, 960, 850, 760]) await check(width, 760);
    await button('素材库').click();
    await button('收起素材栏').waitFor();
    await page.keyboard.press('Escape');
    await button('收起素材栏').waitFor({ state: 'hidden' });
    await button('片段属性').click();
    await page.getByRole('tablist', { name: '剪辑属性面板' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.studio-shade').waitFor({ state: 'hidden' });
    await button('收起多轨').click();
    await page.getByLabel('简览播放头').waitFor();
    await button('展开多轨').click();
    await check(1360, 900);
    assert.equal(await video.getAttribute('src'), src);
    assert.equal(
      await page.evaluate(() => window.handled.filter((x) => x === 'start_render').length),
      requests
    );
    assert.equal(await page.evaluate(() => window.handled.includes('save_editor_project')), false);
  }));
test('工作台 · 大图网格列表、搜索与清空共用当前项目，选择未上主轨的素材会定位到对应素材', (t) =>
  timelineCase(t, async ({ page, button, writes }) => {
    const rail = page.locator('.canvas-rail');
    const before = await writes();
    for (const [label, mode] of [
      ['网格', 'grid'],
      ['列表', 'list'],
      ['大图', 'large'],
    ]) {
      await rail.getByRole('button', { name: label, exact: true }).click();
      assert.equal(await rail.getAttribute('data-layout'), mode);
    }
    const query = rail.getByRole('searchbox');
    await query.fill('没有这种镜头');
    assert.equal(await rail.locator('.canvas-shot,.canvas-source').count(), 0);
    await query.press('Escape');
    assert.equal(await query.inputValue(), '');
    await query.fill('镜头二');
    assert.equal(await rail.locator('.canvas-source').count(), 1);
    await rail.locator('.canvas-source').click();
    await page.locator('.media-library-item[data-selected=true][aria-label="镜头二.mp4"]').waitFor();
    assert.equal(await writes(), before);
  }));
test('工作台 · 色轮拖动可取消，确认写入一次，键盘重置与撤销恢复相同颜色', (t) =>
  timelineCase(t, async ({ page, button, writes, saved }) => {
    const before = await writes();
    const wheel = page.getByRole('group', { name: '中间调色轮' });
    await wheel.scrollIntoViewIfNeeded();
    const bounds = await wheel.boundingBox();
    const drag = async () => {
      await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * 0.76, bounds.y + bounds.height * 0.36, { steps: 10 });
    };
    await drag();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await writes(), before);
    assert.ok(await wheel.isVisible());
    await drag();
    await page.mouse.up();
    await page.waitForFunction(() => !!window.savedDraft().timeline.clips[0].effects?.midtones);
    const color = (await saved()).clips[0].effects.midtones;
    assert.match(color, /^#[a-f0-9]{6}$/i);
    assert.equal(await writes(), before + 1);
    await wheel.press('Home');
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.midtones);
    await button('撤销').click();
    await page.waitForFunction(
      (value) => window.savedDraft().timeline.clips[0].effects?.midtones === value,
      color
    );
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.midtones);
  }));
test('工作台 · 上下剪点跳转只取主画面，简览与多轨展示同一时码', (t) =>
  timelineCase(t, async ({ page, button, right, video, click, saved }) => {
    await right(video, 0.3);
    await click('按场景切分');
    await click('确认切分 2 处');
    await page.waitForFunction(() => window.savedDraft().timeline.clips.length === 5);
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const frame = async (value) =>
      page.waitForFunction(
        (n) => Number(document.querySelector('[aria-label="播放头"]').getAttribute('aria-valuenow')) === n,
        value
      );
    const before = await saved();
    await button('下一个剪点').click();
    await frame(90);
    await button('下一个剪点').click();
    await frame(180);
    await button('上一个剪点').click();
    await frame(90);
    await button('收起多轨').click();
    assert.equal(await page.getByLabel('简览播放头').inputValue(), '90');
    await button('展开多轨').click();
    await frame(90);
    assert.deepEqual(await saved(), before);
  }));

test('工作区设置按需安装组件，快捷连接只保存密钥并选中新模型', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await button('组件管理').click();
    const dialog = page.getByRole('dialog', { name: '工作区设置' });
    await dialog.getByText('已安装 0.0 MB').waitFor();
    await button('模板渲染引擎下载').click();
    await dialog.getByText('已安装 205.5 MB').waitFor();
    await button('模板渲染引擎卸载').click();
    await button('取消').click();
    assert.deepEqual(await page.evaluate(() => window.settingsChanges), ['install']);
    await button('模型连接').click();
    const key = dialog.getByLabel('API Key', { exact: true });
    await key.fill('test-only');
    assert.equal(await key.getAttribute('type'), 'password');
    await dialog.getByLabel('服务商').selectOption('deepseek');
    assert.equal(await key.inputValue(), '');
    await key.fill('test-only');
    await button('检测并使用').click();
    await dialog.getByText(/已设为 AI 剪辑默认模型/).waitFor();
    assert.equal(await key.inputValue(), '');
    const changes = await page.evaluate(() => window.settingsChanges);
    assert.equal(changes.length, 2);
    assert.ok(changes[1].hasKey && changes[1].default);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'complete_llm_edit').length),
      0
    );
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await button('AI 剪辑').click();
    await page.locator('.local-edit-assistant-toolbar select').first().waitFor();
    assert.equal(
      await page.locator('.local-edit-assistant-toolbar select').first().inputValue(),
      'quick-deepseek'
    );
  }));

test('模型连接拒绝坏密钥，切换复用原密钥，取消不请求，统计与实际剪辑使用的模型一致', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await button('模型连接').click();
    const dialog = page.getByRole('dialog', { name: '工作区设置' });
    const key = dialog.getByLabel('API Key', { exact: true });
    await dialog.getByLabel('服务商').selectOption('deepseek');
    await key.fill('bad-fixture');
    await button('检测并使用').click();
    await dialog.getByText(/密钥未通过验证/).waitFor();
    assert.equal(await key.inputValue(), 'bad-fixture');
    assert.equal(await page.evaluate(() => window.settingsChanges.length), 0);
    await key.fill('only-for-test');
    await button('检测并使用').click();
    const models = dialog.getByRole('combobox', { name: '对话模型', exact: true });
    await models.waitFor();
    assert.equal(await models.inputValue(), 'deepseek-flash');
    await page.evaluate(() => {
      window.modelListFailure = true;
    });
    await button('刷新模型').click();
    await dialog.getByText('暂时无法读取模型列表。').waitFor();
    assert.equal(await models.inputValue(), 'deepseek-flash');
    await models.selectOption('deepseek-v4-pro');
    await button('切换并设为默认').click();
    await dialog.getByText(/下次发送时生效/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.settingsChanges.map((row) => row.hasKey)), [
      true,
      false,
    ]);
    await button('测试对话').click();
    await button('取消').click();
    assert.equal(await page.evaluate(() => window.handled.includes('test_llm_provider')), false);
    await button('测试对话').click();
    await button('确认').click();
    await dialog.getByText(/对话测试通过/).waitFor();
    await dialog.getByRole('button', { name: '调用统计' }).click();
    await dialog.getByText(/对话测试$/).waitFor();
    assert.equal(await dialog.locator('.usage-row').count(), 1);
    assert.match(await dialog.innerText(), /估算 ¥0.0004/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await button('AI 剪辑').click();
    await page.locator('.local-edit-assistant textarea').last().fill('调整音量');
    await button('发送剪辑要求').click();
    await page.getByRole('button', { name: /本次 · 120 Token/ }).click();
    await dialog.getByText('回传 $0.00').waitFor();
    assert.equal(await dialog.locator('.usage-row').count(), 2);
    assert.equal(await dialog.locator('.usage-row strong').first().textContent(), 'deepseek-v4-pro');
    assert.equal(
      await page.evaluate(() => window.handled.filter((item) => item === 'complete_llm_edit').length),
      1
    );
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('only-for-test'));
  }));

test('转写模型选择不触发下载，显示进度，取消卸载不删除，确认后可重新安装', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await button('组件管理').click();
    const dialog = page.getByRole('dialog', { name: '工作区设置' });
    const choice = dialog.getByRole('combobox', { name: '本地转写模型' });
    await choice.waitFor();
    assert.equal(await choice.inputValue(), 'whisper-small');
    await choice.selectOption('whisper-medium');
    await dialog.getByText(/新转写将使用所选模型/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.settingsChanges), ['select']);
    await page.evaluate(() => {
      window.holdModel = true;
    });
    await button('Whisper Medium下载').click();
    await dialog.getByText('42%').waitFor();
    assert.equal(await choice.isDisabled(), true);
    await page.evaluate(() => window.finishModel());
    await button('Whisper Medium卸载').waitFor();
    assert.equal(await page.evaluate(() => typeof window.speechProgress), 'undefined');
    await button('Whisper Medium卸载').click();
    await button('取消').click();
    assert.deepEqual(await page.evaluate(() => window.settingsChanges), ['select', 'install']);
    await button('Whisper Medium卸载').click();
    await button('确认').click();
    await button('Whisper Medium下载').waitFor();
    assert.deepEqual(await page.evaluate(() => window.settingsChanges), ['select', 'install', 'remove']);
    assert.equal(await page.evaluate(() => window.handled.filter((cmd) => cmd === 'start_render').length), 0);
  }));
// 导出面板使用真实页面与测试桥接，只有显式导出才申请文件位置。
async function selectDeliveryOption(page, name, option) {
  await page.getByLabel(name, { exact: true }).first().click();
  await page.getByText(option, { exact: true }).last().click();
}

async function startFraming(page, button, name = '智能取景') {
  const count = await page.evaluate(() => window.framingJobs.length);
  await button(name).click();
  await page.waitForFunction((before) => window.framingJobs.length > before, count);
  return page.evaluate(() => window.framingJobs.at(-1));
}

test('智能取景 · 只在裁切时出现，按选区分析并用同一个取景框对比、采用和撤销', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await prepareSegmentExport(page, button);
      assert.equal(await button('智能取景').count(), 0);
      await selectDeliveryOption(page, '导出范围', '入点到出点');
      await selectDeliveryOption(page, '输出帧率', '60 fps');
      await selectDeliveryOption(page, '导出画幅', '竖屏 9:16');
      const frame = page.locator('.delivery-window');
      await frame.press('Home');
      assert.equal(await frame.getAttribute('aria-valuenow'), '0');
      assert.equal(await button('智能取景').count(), 1);
      const job = await startFraming(page, button);
      assert.equal(job.axis, 'x');
      assert.equal(job.visible, 0.75);
      assert.deepEqual(job.coverage, [{ startFrame: 30, endFrame: 270 }]);
      assert.equal(await button('导出所选版本').isDisabled(), true);
      assert.equal(await button('取消分析').isEnabled(), true);
      await page.evaluate(() => {
        window.holdPreview = true;
        window.finishFraming();
      });
      await page.waitForFunction(() => !!window.finishPreview);
      assert.equal(await page.locator('.delivery-window').count(), 0);
      assert.equal(
        await page.locator('.smart-framing button:enabled').filter({ hasText: '采用建议' }).count(),
        0
      );
      await page.evaluate(() => {
        window.holdPreview = false;
        window.finishPreview();
      });
      await frame.waitFor();
      await button('采用建议').waitFor();
      const detail = await page.locator('.smart-framing').innerText();
      for (const label of ['人脸', '选区', '固定', '6 帧']) assert.ok(detail.includes(label), detail);
      const suggested = Number(await frame.getAttribute('aria-valuenow'));
      assert.ok(suggested > 50);
      await button('原取景').click();
      assert.equal(await frame.getAttribute('aria-valuenow'), '0');
      assert.equal(await button('采用建议').isDisabled(), true);
      await button('建议取景').click();
      assert.equal(Number(await frame.getAttribute('aria-valuenow')), suggested);
      await button('采用建议').click();
      assert.equal(Number(await frame.getAttribute('aria-valuenow')), suggested);
      await button('撤销取景').click();
      assert.equal(await frame.getAttribute('aria-valuenow'), '0');
      assert.equal(await page.evaluate(() => window.framingJobs.length), 1);
      assert.equal(await page.evaluate(() => window.exportCalls.length), 0);
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.width), 1080);
    },
    false,
    false,
    { range: { inFrame: 30, outFrame: 270 } }
  ));

test('智能取景 · 对比原位时后台使用原位，切回建议后批量和前台使用预览位置', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await selectDeliveryOption(page, '导出画幅', '竖屏 9:16');
    const frame = page.locator('.delivery-window');
    await frame.press('Home');
    await startFraming(page, button);
    await page.evaluate(() => window.finishFraming());
    await button('原取景').click();
    await button('后台导出').click();
    const queue = page.getByRole('dialog', { name: '导出任务' });
    await queue.waitFor();
    assert.equal(await page.evaluate(() => window.queueCalls[0].request.items[0].job.delivery.x), 0);
    await page.keyboard.press('Escape');
    await queue.waitFor({ state: 'hidden' });
    await button('建议取景').click();
    const offset = await frame.evaluate(
      (element) => Number.parseFloat(element.style.left) / (100 - Number.parseFloat(element.style.width))
    );
    assert.ok(offset > 0.5);
    await button('批量导出').click();
    await button('选择文件夹并加入队列').click();
    await queue.waitFor();
    const queued = await page.evaluate(() => window.queueCalls[1].request.items[0].job.delivery);
    assert.ok(Math.abs(queued.x - offset) < 0.00001);
    await page.keyboard.press('Escape');
    await queue.waitFor({ state: 'hidden' });
    await button('导出所选版本').click();
    await page.waitForFunction(() => window.exportCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.exportCalls[0].job.delivery), queued);
  }));

for (const action of ['预览', '采用', '原位', '撤销', '拖动'])
  test('智能取景 · 单人移动时' + action + '，导出只使用当前显示的跟随或固定取景', (t) =>
    exercise(t, async ({ page, button }) => {
      if (action === '预览') await page.setViewportSize({ width: 760, height: 720 });
      await prepareSegmentExport(page, button);
      await selectDeliveryOption(page, '导出画幅', '竖屏 9:16');
      const frame = page.locator('.delivery-window');
      await frame.press('Home');
      await startFraming(page, button);
      await page.evaluate(() => window.finishFraming('moving'));
      await button('采用建议').waitFor();
      const panel = page.locator('.smart-framing');
      const detail = await panel.innerText();
      for (const label of ['跟随人脸', '30 帧', '播放', '拖动', '固定'])
        assert.ok(detail.includes(label), detail);
      if (action === '预览') {
        const controls = await panel.boundingBox();
        const footer = await page.locator('.delivery-footer').boundingBox();
        assert.ok(controls.y + controls.height <= footer.y + 1, '建议和确认操作不应被固定导出栏挡住');
      }
      if (action === '原位') await button('原取景').click();
      if (action === '采用' || action === '撤销' || action === '拖动') {
        await button('采用建议').click();
        assert.match(await panel.innerText(), /跟随人脸/);
      }
      if (action === '撤销') await button('撤销取景').click();
      if (action === '拖动') {
        const rect = await frame.boundingBox();
        const x = rect.x + rect.width / 2,
          y = rect.y + rect.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 18, y);
        await page.mouse.up();
        await button('智能取景').waitFor();
        assert.doesNotMatch(await panel.innerText(), /跟随人脸/);
      }
      const shown = Number(await frame.getAttribute('aria-valuenow'));
      await button('导出所选版本').click();
      await page.waitForFunction(() => window.exportCalls.length === 1);
      const delivery = await page.evaluate(() => window.exportCalls[0].job.delivery);
      if (action === '预览' || action === '采用') {
        assert.equal(delivery.follow?.axis, 'x');
        const { points } = delivery.follow;
        assert.ok(points.length > 1 && points.at(-1).offset > points[0].offset);
      } else {
        assert.equal(delivery.follow, undefined);
        assert.equal(Math.round(delivery.x * 100), shown);
        if (action !== '拖动') assert.equal(delivery.x, 0);
      }
    })
  );

test('智能取景 · 选区内移动播放头可对比人脸轨迹，首帧居中仍可切回固定居中', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await prepareSegmentExport(page, button);
      await selectDeliveryOption(page, '导出范围', '入点到出点');
      await selectDeliveryOption(page, '导出画幅', '竖屏 9:16');
      await startFraming(page, button);
      await page.evaluate(() => window.finishFraming('fromCenter'));
      await button('采用建议').waitFor();
      await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
      const frame = page.locator('.delivery-window');
      assert.equal(await frame.getAttribute('aria-valuenow'), '50');
      const ruler = page.getByLabel('时间标尺', { exact: true });
      await ruler.click({ position: { x: (await ruler.boundingBox()).width * 0.7, y: 12 } });
      await page.locator('.delivery-window[aria-valuenow="100"]').waitFor();
      await button('原取景').click();
      assert.equal(await frame.getAttribute('aria-valuenow'), '50');
      await button('建议取景').click();
      assert.equal(await frame.getAttribute('aria-valuenow'), '100');
      await button('采用建议').click();
      await button('后台导出').click();
      const queue = page.getByRole('dialog', { name: '导出任务' });
      await queue.waitFor();
      const tracked = await page.evaluate(() => window.queueCalls[0].request.items[0].job.delivery);
      assert.deepEqual([tracked.start, tracked.end, tracked.follow.axis], [30, 270, 'x']);
      assert.equal(tracked.follow.points.length, 30);
      assert.deepEqual(tracked.follow.points[0], { frame: 0, offset: 0.5 });
      assert.deepEqual(tracked.follow.points.at(-1), { frame: 232, offset: 1 });
      await page.keyboard.press('Escape');
      await queue.waitFor({ state: 'hidden' });
      assert.ok(await button('居中').isEnabled());
      await button('居中').click();
      assert.equal(await frame.getAttribute('aria-valuenow'), '50');
      await button('导出所选版本').click();
      await page.waitForFunction(() => window.exportCalls.length === 1);
      const centered = await page.evaluate(() => window.exportCalls[0].job.delivery);
      assert.equal(centered.follow, undefined);
      assert.equal(centered.x, 0.5);
    },
    false,
    false,
    { range: { inFrame: 30, outFrame: 270 } }
  ));

test('智能取景 · 分析时可取消，收起和切换面板停止当前任务，迟到回执不得覆盖手动取景', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await selectDeliveryOption(page, '导出画幅', '竖屏 9:16');
    const frame = page.locator('.delivery-window');
    await frame.press('Home');
    const keys = [];
    for (const action of ['取消分析', '收起属性', '字幕']) {
      const job = await startFraming(page, button);
      keys.push(job.reviewKey);
      await page.evaluate(() => {
        window.previousFraming = window.finishFraming;
      });
      if (action === '字幕') await page.getByRole('tab', { name: action, exact: true }).click();
      else await button(action).click();
      await page.waitForFunction((count) => window.framingCancels.length === count, keys.length);
      if (action !== '取消分析') await button('导出').click();
      await frame.waitFor();
      assert.equal(await frame.getAttribute('aria-valuenow'), '0');
    }
    assert.deepEqual(await page.evaluate(() => window.framingCancels), keys);
    await startFraming(page, button);
    await page.evaluate(() => {
      window.previousFraming();
      window.finishFraming('uncertain');
    });
    await button('重试').waitFor();
    assert.match(await page.locator('.smart-framing').innerText(), /手动/);
    assert.equal(await button('采用建议').count(), 0);
    await frame.waitFor();
    assert.equal(await frame.getAttribute('aria-valuenow'), '0');
    await startFraming(page, button, '重试');
    await page.evaluate(() => window.finishFraming('weak'));
    await button('重试').waitFor();
    assert.match(await page.locator('.smart-framing').innerText(), /手动/);
    await frame.waitFor();
    assert.equal(await frame.getAttribute('aria-valuenow'), '0');
  }));

test('智能取景 · 出错后能重试，窄屏上下裁切提示遮盖风险，居中与手动调整结束建议', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.setViewportSize({ width: 760, height: 720 });
    await prepareSegmentExport(page, button);
    await selectDeliveryOption(page, '导出画幅', '横屏 16:9');
    const job = await startFraming(page, button);
    assert.equal(job.axis, 'y');
    assert.equal(job.visible, 0.421875);
    await page.evaluate(() => window.finishFraming('error'));
    await page.locator('.smart-framing [role=alert]').waitFor();
    await startFraming(page, button, '重试');
    await page.evaluate(() => window.finishFraming('clipped'));
    await button('采用建议').waitFor();
    const panel = page.locator('.smart-framing');
    assert.match(await panel.innerText(), /可能.*裁/);
    assert.match(await panel.innerText(), /遮挡|遮盖/);
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    await button('放弃建议').click();
    const slider = page.getByLabel('从上向下调整取景');
    await slider.press('Home');
    await startFraming(page, button);
    await page.evaluate(() => window.finishFraming('detail'));
    await button('采用建议').waitFor();
    assert.match(await panel.innerText(), /细节/);
    await button('居中').click();
    assert.equal(await slider.inputValue(), '50');
    assert.equal(await button('采用建议').count(), 0);
    await slider.press('ArrowDown');
    assert.equal(await slider.inputValue(), '49');
    assert.ok(await button('智能取景').isEnabled());
  }));

test('智能取景 · 修改参数和选区、收起导出、切换时间线均不沿用未采用的建议', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await prepareSegmentExport(page, button);
      await selectDeliveryOption(page, '导出画幅', '竖屏 9:16');
      const frame = page.locator('.delivery-window');
      await frame.press('Home');
      for (const change of ['输出帧率', '导出范围', '收起', '切换']) {
        await startFraming(page, button);
        await page.evaluate(() => window.finishFraming());
        await button('采用建议').waitFor();
        assert.ok(Number(await frame.getAttribute('aria-valuenow')) > 50);
        if (change === '切换') {
          await button('+ 新时间线').click();
          await page.getByRole('tab', { name: '时间线 2' }).waitFor();
          await button('导出').click();
          assert.equal(await button('智能取景').count(), 0);
        } else {
          if (change === '收起') {
            await page.keyboard.press('Escape');
            await page.locator('.delivery-layout').waitFor({ state: 'hidden' });
            await button('导出').click();
          } else {
            await page.getByLabel(change, { exact: true }).first().scrollIntoViewIfNeeded();
            await selectDeliveryOption(page, change, change === '输出帧率' ? '25 fps' : '入点到出点');
          }
          assert.equal(await frame.getAttribute('aria-valuenow'), '0');
        }
        assert.equal(await button('采用建议').count(), 0);
      }
    },
    false,
    false,
    { range: { inFrame: 30, outFrame: 270 } }
  ));
test('格式导出 · 快捷平台、编码和目标体积只作用于本次导出，选择可取消', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await page.evaluate(() => {
      window.exportChoices = [null, '/fixture/phone.mp4'];
    });
    await selectDeliveryOption(page, '导出预设', '抖音 / 快手');
    await page.locator('.delivery-window').waitFor();
    await selectDeliveryOption(page, '视频编码', 'H.265');
    await selectDeliveryOption(page, '输出帧率', '25 fps');
    await selectDeliveryOption(page, '画质与体积', '目标大小');
    const size = page.getByLabel('目标大小（MB）');
    await size.fill('0');
    assert.ok(await button('导出所选版本').isDisabled());
    await size.fill('8');
    await button('导出所选版本').click();
    await page.waitForFunction(() => window.exportChoices.length === 1);
    assert.equal(await page.evaluate(() => window.exportCalls.length), 0);
    await button('导出所选版本').click();
    await page.waitForFunction(() => window.exportCalls.length === 1);
    const result = await page.evaluate(() => ({
      payload: window.exportCalls[0],
      outputs: window.exportExtensions,
      source: window.savedDraft().timeline.width,
    }));
    assert.equal(result.source, 1080);
    const d = result.payload.job.delivery;
    assert.equal(d.width, 1080);
    assert.equal(d.height, 1920);
    assert.equal(d.profile.codec, 'hevc');
    assert.equal(d.profile.fps, 25);
    assert.ok(d.profile.bitrateKbps > 5800 && d.profile.bitrateKbps < 6300);
    assert.deepEqual(result.outputs, ['mp4', 'mp4']);
    assert.ok(!result.payload.savedExport);
  }));
test('格式导出 · 母版和独立音频字幕切换，窄屏能直接使用导出按钮', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await selectDeliveryOption(page, '视频编码', 'ProRes 422 HQ');
    await page.locator('.delivery-footer').getByText(/MOV/).first().waitFor();
    await page.evaluate(() => {
      window.exportChoices = ['/fixture/mix.wav', '/fixture/edited.ass'];
    });
    await button('仅音频').click();
    assert.equal(await page.getByLabel('导出画幅', { exact: true }).count(), 0);
    await selectDeliveryOption(page, '音频格式', 'WAV');
    await button('导出音频').click();
    await page.waitForFunction(() => window.exportCalls.length === 1);
    await page.evaluate(() => window.emitExport({ type: 'result', output: '/fixture/mix.wav' }));
    await page
      .getByText(/音频已保存/)
      .first()
      .waitFor();
    await page.setViewportSize({ width: 760, height: 720 });
    if (!(await button('仅字幕').isVisible())) await button('导出').click();
    await button('仅字幕').click();
    await selectDeliveryOption(page, '字幕格式', 'ASS');
    const action = button('导出字幕');
    const box = await action.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 720);
    await action.click();
    await page.waitForFunction(() => window.exportCalls.length === 2);
    const details = await page.evaluate(() => ({
      formats: window.exportCalls.map((v) => v.job.delivery.profile),
      extensions: window.exportExtensions,
    }));
    assert.deepEqual(details.extensions, ['wav', 'ass']);
    assert.deepEqual(details.formats, [
      { kind: 'audio', codec: 'wav' },
      { kind: 'subtitles', format: 'ass' },
    ]);
  }));

test('格式导出 · 自定义尺寸需要偶数，重置不改工程，关闭下拉框不关闭右栏', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await selectDeliveryOption(page, '导出画幅', '自定义尺寸');
    await page.getByLabel('导出宽度', { exact: true }).fill('1919');
    assert.ok(await page.locator('.delivery-footer .primary').isDisabled());
    await page.getByLabel('导出宽度', { exact: true }).fill('1920');
    await page.getByLabel('导出高度', { exact: true }).fill('1080');
    await page
      .locator('.delivery-footer')
      .getByText(/1920 × 1080/)
      .waitFor();
    await page.getByLabel('视频编码', { exact: true }).first().click();
    await page.keyboard.press('Escape');
    await page.getByRole('group', { name: '本次导出' }).getByRole('button', { name: '重置' }).click();
    assert.ok(await button('导出视频').isEnabled());
    assert.equal(await page.evaluate(() => window.exportCalls.length), 0);
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.height), 1440);
    await page.setViewportSize({ width: 1180, height: 640 });
    await page.locator('.delivery-layout').waitFor();
    const footer = await page.locator('.delivery-footer').boundingBox();
    const timeline = await page.locator('.studio-timeline').boundingBox();
    assert.ok(
      footer && timeline && footer.y + footer.height <= 641 && timeline.x + timeline.width <= footer.x + 1
    );
  }));

test('后台队列 · 文件夹取消不执行，后台提交不打断预览和切换时间线，历史清空只发一次', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await page.evaluate(() => {
      window.cancelQueueFolder = true;
    });
    await button('后台导出').click();
    await page.waitForFunction(() => window.queueCalls?.length === 1);
    assert.equal(await page.getByRole('dialog', { name: '导出任务' }).count(), 0);
    await page.evaluate(() => {
      window.cancelQueueFolder = false;
    });
    await button('后台导出').click();
    const dialog = page.getByRole('dialog', { name: '导出任务' });
    await dialog.waitFor();
    const task = dialog.getByRole('listitem').first();
    await task.getByRole('button', { name: '暂停', exact: true }).click();
    await task.getByRole('button', { name: '恢复', exact: true }).click();
    await dialog.getByRole('button', { name: '暂停队列' }).click();
    await dialog.getByRole('button', { name: '恢复队列' }).click();
    await dialog.getByRole('radio', { name: '串行（1）' }).check({ force: true });
    await page.waitForFunction(() => window.queueData.parallelism === 1);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    const before = await page.evaluate(() => ({
      calls: window.queueCalls,
      foreground: window.exportCalls,
      actions: window.queueActions.map((a) => a.action),
      choosers: window.handled.filter((c) => c === 'choose_output').length,
    }));
    assert.equal(before.calls.length, 2);
    assert.notEqual(before.calls[0].request.requestId, before.calls[1].request.requestId);
    assert.equal(before.foreground.length, 0);
    assert.equal(before.choosers, 0);
    assert.equal(before.calls[1].request.items[0].job.output.path, '');
    assert.deepEqual(before.actions, ['pause', 'resume', 'pauseAll', 'resumeAll', 'serial']);
    await button('+ 新时间线').click();
    await page.getByRole('tab', { name: '时间线 2' }).waitFor();
    await button('导出任务').click();
    await dialog.waitFor();
    await dialog.getByRole('button', { name: '取消', exact: true }).first().click();
    await dialog.getByRole('tab', { name: '历史' }).click();
    await dialog.getByRole('button', { name: '清空记录' }).click();
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), true);
    await dialog.getByRole('button', { name: '清空记录' }).click();
    await button('确认清空').click();
    await page.waitForFunction(() => !window.queueData.items.length);
    assert.equal(
      await page.evaluate(() => window.queueActions.filter((a) => a.action === 'clear').length),
      1
    );
  }));
test('后台队列 · 两条时间线与两个平台一次提交，不复用前台确认或偷偷修改画幅', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('+ 新时间线').click();
    await page.getByRole('tab', { name: '时间线 2' }).waitFor();
    await prepareSegmentExport(page, button);
    await button('批量导出').click();
    const batch = page.getByRole('dialog', { name: /批量导出/ });
    await batch.waitFor();
    const choose = async (name) => batch.getByRole('checkbox', { name, exact: true }).click();
    await choose('主剪辑');
    await choose('当前导出设置');
    await choose('抖音 / 快手');
    await choose('小红书');
    await batch.getByRole('button', { name: '选择文件夹并加入队列' }).click();
    const dialog = page.getByRole('dialog', { name: '导出任务' });
    await dialog.waitFor();
    await dialog.getByRole('listitem').nth(3).waitFor();
    const data = await page.evaluate(() => ({
      calls: window.queueCalls,
      foreground: window.exportCalls,
      master: window.savedDraft().timeline,
    }));
    assert.equal(data.calls.length, 1);
    const { items } = data.calls[0].request;
    assert.equal(items.length, 4);
    assert.equal(data.foreground.length, 0);
    assert.equal(data.master.height, 1440);
    assert.ok(
      items.every(
        (item) => item.job.kind === 'timeline' && item.job.output.path === '' && !item.job.verifyMovie
      )
    );
    assert.deepEqual(
      items.map((item) => item.job.delivery?.height ?? item.job.timeline.height).sort(),
      [1440, 1440, 1920, 1920]
    );
    await page.setViewportSize({ width: 800, height: 680 });
    const rect = await dialog.boundingBox();
    assert.ok(
      rect && rect.x >= 0 && rect.width + rect.x <= 801 && rect.y >= 0 && rect.y + rect.height <= 681
    );
    await dialog.getByRole('button', { name: '置顶' }).last().click();
    await page.waitForFunction(() => window.queueActions?.at(-1)?.action === 'first');
    await button('关闭导出任务').click();
    await dialog.waitFor({ state: 'hidden' });
  }));

test('后台队列 · 保留失败任务与成片记录，定位和重试都只针对所选项', (t) =>
  exercise(t, async ({ page, button }) => {
    await prepareSegmentExport(page, button);
    await page.evaluate(() => {
      const now = Date.now();
      const common = {
        batchId: 'batch',
        projectName: '测试工程',
        label: '小红书',
        createdAt: now - 15000,
        finishedAt: now,
        retryable: false,
      };
      window.queueData = {
        paused: false,
        parallelism: 2,
        items: [
          { ...common, id: 'done', fileName: '横版-已完成.mp4', status: 'completed', bytes: 9876543 },
          {
            ...common,
            id: 'bad',
            fileName: '竖版-重试.mp4',
            status: 'failed',
            retryable: true,
            message: '请检查保存目录。',
          },
        ],
      };
    });
    await button('导出历史').click();
    const dialog = page.getByRole('dialog', { name: '导出任务' });
    await dialog.waitFor();
    await dialog.getByText('横版-已完成.mp4').waitFor();
    await dialog.getByRole('button', { name: '定位', exact: true }).click();
    await dialog.getByRole('button', { name: '重试', exact: true }).click();
    await dialog.getByRole('tab', { name: '队列', exact: true }).click();
    await dialog.getByText('竖版-重试.mp4').waitFor();
    await button('关闭导出任务').click();
    assert.deepEqual(await page.evaluate(() => window.queueActions.map((a) => [a.action, a.id])), [
      ['reveal', 'done'],
      ['retry', 'bad'],
    ]);
    await page.evaluate(() => {
      const item = window.queueData.items[1];
      item.status = 'completed';
      item.finishedAt = Date.now();
      item.bytes = 299042;
    });
    await page
      .getByText(/后台导出已完成/)
      .first()
      .waitFor();
    await page.getByRole('button', { name: '导出任务', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.exportCalls.length), 0);
  }));

test('工程归档 · 验证已保存修订、取消导入、无效结果与新副本切换', (t) =>
  exercise(t, async ({ page, button }) => {
    const invokeArchive = async () => {
      await button('工程菜单').click();
      await button('工程归档与迁移').click();
    };
    await invokeArchive();
    await button('导出归档文件夹').click();
    await page
      .getByText(/已归档 1 个素材/)
      .first()
      .waitFor();
    assert.equal(await page.evaluate(() => window.lastArchive.projectId), 'sample-project');
    assert.match(await page.evaluate(() => window.lastArchive.expectedRevision), /^r\d+$/);
    await page.evaluate(() => {
      window.cancelArchive = true;
    });
    await button('导入为新工程').click();
    await button('导入为新工程').waitFor();
    await page.evaluate(() => {
      window.cancelArchive = false;
      window.damagedArchive = true;
    });
    await button('导入为新工程').click();
    await page
      .getByText(/归档结果无法核对/)
      .first()
      .waitFor();
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'open_editor_project').length),
      1
    );
    await page.evaluate(() => {
      window.damagedArchive = false;
    });
    await button('导入为新工程').click();
    await page.waitForFunction(
      () => document.querySelector('.editor-project-bar input')?.value === '归档样片'
    );
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'open_editor_project').length),
      2
    );
    assert.equal(await page.evaluate(() => window.handled.includes('save_editor_project')), false);
  }));

test('双监视器 · 源选段独立打开，窄窗口切换，换工程释放选段', (t) =>
  exercise(
    t,
    async ({ page, button, open }) => {
      await page.setViewportSize({ width: 1760, height: 900 });
      await button('素材').click();
      const library = page.getByRole('region', { name: '工程素材库' });
      await library.getByRole('button', { name: '片头.mp4', exact: true }).click();
      await button('在源监视器打开').click();
      const deck = page.locator('.monitor-deck');
      await deck.locator('.workbench-source-monitor').waitFor({ state: 'visible' });
      assert.ok(await deck.locator('.studio-monitor').isVisible());
      const source = page.getByRole('region', { name: '源监视器', exact: true });
      if (process.env.CC_SOURCE_SAMPLE) {
        const slider = source.getByRole('slider', { name: '源素材位置' });
        await slider.fill('75');
        assert.equal(await source.getByLabel('源素材时码').innerText(), '00:00:02:15');
        await source.getByRole('button', { name: '设置入点 I' }).click();
        await source.getByRole('button', { name: '播放源素材' }).click();
        await source.getByRole('button', { name: '暂停源素材' }).waitFor();
      }
      await page.setViewportSize({ width: 800, height: 740 });
      try {
        await deck.locator('.studio-monitor').waitFor({ state: 'hidden' });
      } catch (reason) {
        t.diagnostic(
          await page.evaluate(() =>
            JSON.stringify({
              viewport: innerWidth,
              preview: document.querySelector('.workbench-preview')?.getBoundingClientRect().width,
              mode: document.querySelector('.workbench-preview')?.getAttribute('data-monitor-view'),
              display: getComputedStyle(document.querySelector('.studio-monitor')).display,
            })
          )
        );
        throw reason;
      }
      await button('节目画面').click();
      assert.ok(await deck.locator('.studio-monitor').isVisible());
      assert.equal(await deck.locator('.workbench-source-monitor').isVisible(), false);
      await button('源素材画面').click();
      assert.ok(await deck.locator('.workbench-source-monitor').isVisible());
      await open();
      await deck.waitFor({ state: 'detached' });
    },
    false,
    false,
    { sourceMonitor: true }
  ));

test('工作区可打开键盘快捷键设置，关闭后保留当前工程', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('工作区').click();
    await button('键盘快捷键').click();
    const dialog = page.getByRole('dialog', { name: /快捷键/ });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await page.locator('.editor-track-clip').first().isVisible());
  }));

test('素材组织 · 素材箱、标签、收藏与智能集合保存后重开', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await button('素材').click();
    const library = page.getByRole('region', { name: '工程素材库' });
    await button('管理素材箱').click();
    const bin = page.getByRole('dialog', { name: /素材箱/ });
    await bin.getByText('素材箱名称').locator('input').fill('拍摄');
    await button('保存素材箱').click();
    await page.keyboard.press('Escape');
    await bin.waitFor({ state: 'hidden' });
    await library.getByRole('button', { name: '片头.mp4', exact: true }).click();
    await page.getByLabel('移动到素材箱').selectOption({ label: '拍摄' });
    await button('收藏素材').click();
    await page.getByLabel('添加素材标签').fill('采访');
    await button('添加标签').click();
    await page.getByLabel('素材箱筛选').selectOption({ label: '拍摄' });
    await button('只看收藏').click();
    await button('管理智能集合').click();
    const collection = page.getByRole('dialog', { name: /智能集合/ });
    await collection.getByText('智能集合名称').locator('input').fill('精选原片');
    await button('保存集合').click();
    await page.keyboard.press('Escape');
    await collection.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => window.savedDraft().media_catalog?.collections?.length === 1);
    const catalog = await page.evaluate(() => window.savedDraft().media_catalog);
    assert.equal(catalog.bins[0].name, '拍摄');
    assert.deepEqual(
      Object.values(catalog.entries).map(({ tags, favorite }) => ({ tags, favorite })),
      [{ tags: ['采访'], favorite: true }]
    );
    await open();
    if (!(await library.isVisible())) await button('素材').click();
    await page.getByLabel('智能集合', { exact: true }).selectOption({ label: '精选原片' });
    await library.getByText('已收藏', { exact: true }).first().waitFor();
    assert.equal(await page.getByLabel('素材箱筛选').inputValue(), catalog.bins[0].id);
  }));

test('预渲染 · 仅预热当前入出点，标出缓存并在切换工程时清除旧回执', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await button('设为入点（I）').click();
    await button('设为出点，包含当前帧（O）').click();
    await button('预览设置').click();
    await button('预渲染选区').click();
    await page.getByText('所选区间已预渲染。', { exact: true }).waitFor();
    assert.equal(
      await page.locator('.timeline-cache-track').getAttribute('aria-label'),
      '已缓存 1 个预览区间'
    );
    const iframe = page.frames().find((frame) => frame.url().startsWith('https://local-preview.invalid/'));
    assert.ok(iframe);
    await iframe.evaluate(() => {
      window.partialCache = true;
    });
    await button('预渲染选区').click();
    await page.getByText('未保留完整选区缓存，请查看时间标尺。', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await open();
    await page.locator('.timeline-cache-track').waitFor({ state: 'detached' });
  }));

test('三点覆盖 · 取消无写入，确认后一步撤销片段和字幕', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await button('素材').click();
    const library = page.getByRole('region', { name: '工程素材库' });
    await library.getByRole('button', { name: '片头.mp4', exact: true }).click();
    const before = await page.evaluate(() => window.savedDraft());
    const overwrite = page.getByRole('alertdialog', { name: '确认覆盖' });
    await button('覆盖').click();
    await overwrite.waitFor();
    assert.match(await overwrite.innerText(), /移除 2 条字幕/);
    await overwrite.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.savedDraft()), before);
    await button('覆盖').click();
    await overwrite.getByRole('button', { name: '确认覆盖', exact: true }).click();
    await page.waitForFunction(
      () =>
        window.savedDraft().editing.captions.length === 0 &&
        window.savedDraft().timeline.clips[0].id !== 'clip01'
    );
    await button('撤销').click();
    await page.waitForFunction(
      () =>
        window.savedDraft().editing.captions.length === 2 &&
        window.savedDraft().timeline.clips[0].id === 'clip01'
    );
  }));

test('视觉合成 · 网格和遮罩只改变预览，透明母版明确写入 4444 MOV', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('预览设置').click();
    await button('透明网格').click();
    await page.waitForFunction(() => window.lastPreviewSettings?.alphaView === 'grid');
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    await button('黑白遮罩').click();
    await page.waitForFunction(() => window.lastPreviewSettings?.alphaView === 'matte');
    await page.keyboard.press('Escape');
    await prepareSegmentExport(page, button);
    await page.evaluate(() => {
      window.exportChoices = ['/fixture/composite.mov'];
    });
    await selectDeliveryOption(page, '导出预设', '透明母版');
    await button('导出所选版本').click();
    await page.waitForFunction(() => window.exportCalls?.length === 1);
    const job = await page.evaluate(() => window.exportCalls[0].job);
    assert.equal(job.previewSettings, undefined);
    assert.equal(job.delivery.profile.codec, 'prores4444');
    assert.equal(job.delivery.profile.container, 'mov');
    assert.equal(job.delivery.profile.audio, 'pcm');
    assert.equal(job.output.path, '/fixture/composite.mov');
  }));

test('视觉合成 · 抠像柔化、溢色、透明模式和 XY 曲线写回工程并重开', (t) =>
  exercise(t, async ({ page, button, open }) => {
    const panel = page.locator('.clip-inspector');
    await page.locator('.editor-track-row.video .editor-track-clip').first().click();
    if (!(await panel.isVisible())) await button('片段属性').click();
    async function section(title) {
      const group = panel.getByRole('region', { name: title, exact: true });
      const toggle = group.locator('button[aria-expanded]').first();
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      return group;
    }
    const chroma = await section('绿幕抠像');
    await chroma.locator('label.ui-switch').filter({ hasText: '启用色度抠像' }).click();
    await button('蓝幕').click();
    for (const [label, value] of [
      ['边缘柔化数值', '28'],
      ['溢色抑制数值', '68'],
    ]) {
      const control = chroma.getByLabel(label, { exact: true });
      await control.fill(value);
      await control.press('Enter');
    }
    await chroma.locator('label.ui-switch').filter({ hasText: '反转抠像' }).click();
    await section('颗粒与混合');
    await selectDeliveryOption(page, '混合模式', '柔光');
    await selectDeliveryOption(page, 'Alpha 输入', '预乘');
    await section('关键帧与曲线');
    await button('位置路径').click();
    await button('添加路径点').click();
    const position = panel.getByLabel('路径 X（%）', { exact: true });
    await position.fill('31');
    await position.press('Enter');
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects?.keyframes?.x?.[0]?.value === 31
    );
    const result = await page.evaluate(() => window.savedDraft().timeline.clips[0].effects);
    assert.deepEqual(
      [
        result.chroma,
        result.chromaSoftness,
        result.spillSuppression,
        result.invertKey,
        result.blend,
        result.alphaMode,
      ],
      ['#0000FF', 28, 68, true, 'softlight', 'premultiplied']
    );
    assert.equal(result.keyframes.y[0].frame, result.keyframes.x[0].frame);
    await open();
    await page.locator('.editor-track-row.video .editor-track-clip').first().click();
    if (!(await panel.isVisible())) await button('片段属性').click();
    await section('绿幕抠像');
    assert.equal(await panel.getByLabel('溢色抑制数值', { exact: true }).inputValue(), '68');
  }));

test('视觉合成 · 父级菜单在滚动定位后可打开，用户继续滚动或按 Esc 会关闭', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('图文').click();
    await button('添加矩形').click();
    await button('添加角标').click();
    await page.locator('.editor-playback button[aria-label=播放]:enabled').waitFor();
    const select = page.getByRole('combobox', { name: '父级图层' });
    await select.click();
    const option = page.getByRole('option', { name: /矩形/ });
    await option.waitFor();
    await page.keyboard.press('Escape');
    await option.waitFor({ state: 'detached' });
    await select.click();
    await option.waitFor();
    await select.evaluate((el) => {
      const area = el.closest('.workbench-scroll');
      area.scrollTop = 0;
    });
    await option.waitFor({ state: 'detached' });
    assert.equal(await select.getAttribute('aria-expanded'), 'false');
  }));

test('视觉合成 · 父级关联、路径写入、重开和移除父层后撤销', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await button('图文').click();
    await button('添加矩形').click();
    const panel = page.locator('.graphics-workspace');
    await button('添加标题').click();
    await panel.getByRole('combobox', { name: '父级图层' }).click();
    await page.getByRole('option', { name: /矩形/ }).click();
    await page.waitForFunction(() => window.savedDraft().timeline.graphics?.[1]?.parentId);
    await panel.locator('label.ui-switch').filter({ hasText: '画布写入路径' }).click();
    await button('添加路径点').click();
    await page.waitForFunction(() => window.savedDraft().timeline.graphics[1].motionPath?.length === 1);
    const handle = button('写入图文路径位置');
    await handle.press('Shift+ArrowRight');
    await page.waitForFunction(() => window.savedDraft().timeline.graphics[1].motionPath?.[0]?.x === 5);
    const target = panel.getByLabel('路径帧', { exact: true });
    await target.fill('44');
    await target.press('Enter');
    await page.waitForFunction(() => document.querySelector('input[aria-label="路径帧"]')?.value === '44');
    await handle.press('Shift+ArrowDown');
    await page.waitForFunction(() => window.savedDraft().timeline.graphics[1].motionPath?.[1]?.frame === 44);
    await button('上一图文路径点').click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="路径帧"]')?.value === '0');
    const before = await page.evaluate(() => window.savedDraft().timeline.graphics);
    assert.equal(before[1].parentId, before[0].id);
    assert.equal(before[1].x, 50);
    await open();
    await button('图文').click();
    await panel.locator('.graphic-layer').filter({ hasText: '矩形' }).click();
    await button('删除图文').click();
    await page.waitForFunction(() => window.savedDraft().timeline.graphics?.length === 1);
    const [rest] = await page.evaluate(() => window.savedDraft().timeline.graphics);
    assert.equal(rest.parentId, undefined);
    assert.equal(rest.x, 55);
    assert.ok(rest.motionPath.some((point) => point.frame === 44 && point.y === 5));
    await button('撤销').click();
    await page.waitForFunction(() => window.savedDraft().timeline.graphics?.[1]?.parentId);
    assert.deepEqual(await page.evaluate(() => window.savedDraft().timeline.graphics), before);
  }));

test('图文轨 · 拖动与裁剪只提交一次，撤销重做且重开仍能独立修改', (t) =>
  exercise(t, async ({ page, button, open }) => {
    await button('图文').click();
    await page.getByRole('tab', { name: '图文', exact: true }).waitFor();
    await page.getByRole('button', { name: '添加标题', exact: true }).first().click();
    await page.waitForFunction(() => window.savedDraft().timeline.graphics?.length === 1);
    const layer = page.locator('.graphic-lane-item').first();
    const bounds = await layer.boundingBox();
    assert.ok(bounds && bounds.width > 28);
    const before = await page.evaluate(() => window.savedDraft().timeline.graphics[0]);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 68, bounds.y + bounds.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction(
      (start) => window.savedDraft().timeline.graphics[0].start > start,
      before.start
    );
    const moved = await page.evaluate(() => window.savedDraft().timeline.graphics[0]);
    assert.equal(before.duration, moved.duration);
    await button('撤销').click();
    await page.waitForFunction(
      (start) => window.savedDraft().timeline.graphics[0].start === start,
      before.start
    );
    await button('重做').click();
    await page.waitForFunction(
      (start) => window.savedDraft().timeline.graphics[0].start === start,
      moved.start
    );
    const changed = await layer.boundingBox();
    await page.mouse.move(changed.x + changed.width - 4, changed.y + changed.height / 2);
    await page.mouse.down();
    await page.mouse.move(changed.x + changed.width - 26, changed.y + changed.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(
      (duration) => window.savedDraft().timeline.graphics[0].duration < duration,
      moved.duration
    );
    await open();
    await layer.waitFor();
    await layer.click();
    assert.equal(
      await page.getByRole('tab', { name: '图文', exact: true }).getAttribute('aria-selected'),
      'true'
    );
  }));

test('多语言 · SRT 导入和隐藏轨独立导出使用同一编号，主字幕与词级时码保持原样', (t) =>
  exercise(t, async ({ page, button, open }) => {
    const trackPanel = page.getByRole('tab', { name: '字幕', exact: true });
    const before = await page.evaluate(() => window.savedDraft().editing.captions);
    await button('导出').click();
    await trackPanel.click();
    await button('导入 SRT').click();
    const dialog = page.getByRole('dialog', { name: '导入 SRT 字幕' });
    const contents =
      '1\n00:00:01,000 --> 00:00:02,800\nFirst light\n\n2\n00:00:03,000 --> 00:00:04,500\nSecond shot\n';
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: 'en.srt', mimeType: 'text/plain', buffer: Buffer.from(contents) });
    await dialog.getByLabel('语言代码').fill('en');
    await dialog.getByLabel('轨道标签').fill('英字幕');
    await button('添加字幕轨').click();
    const languageLane = page.getByRole('group', { name: '字幕轨 · 英字幕' });
    await languageLane.getByRole('button', { name: 'Second shot', exact: true }).click();
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('.workbench-properties textarea')).some(
        (el) => el.value === 'Second shot'
      )
    );
    await languageLane.getByRole('button', { name: '隐藏英字幕' }).click();
    assert.equal(await page.getByRole('checkbox', { name: '显示本轨' }).isChecked(), false);
    await page.waitForFunction(() => window.savedDraft().editing.caption_tracks?.[0]?.enabled === false);
    const saved = await page.evaluate(() => window.savedDraft());
    assert.deepEqual(saved.editing.captions, before);
    assert.equal(saved.editing.caption_tracks[0].captions[1].text, 'Second shot');
    await open();
    await page.evaluate(() => {
      window.exportCalls = [];
      window.exportChoices = ['/fixture/english.srt'];
    });
    await button('导出').click();
    await button('仅字幕').click();
    const id = saved.editing.caption_tracks[0].id;
    await page.getByLabel('导出字幕轨').selectOption(id);
    await button('导出字幕').click();
    await page.waitForFunction(() => window.exportCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.exportCalls[0].job.delivery.profile), {
      kind: 'subtitles',
      format: 'srt',
      trackId: id,
    });
  }));

async function inspectSubject(page, button) {
  await page.locator('.editor-track-row.video .editor-track-clip').first().click();
  if (!(await page.locator('.clip-inspector').isVisible())) await button('片段属性').click();
  const group = page.locator('.clip-inspector').getByRole('region', { name: '主体抠图', exact: true });
  const toggle = group.locator('button[aria-expanded]').first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return group;
}

test('智能画面 · 场景分析后中文语义查找和源监视器选段，输入与切换不会重复分析', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.setViewportSize({ width: 1760, height: 920 });
      await button('素材').click();
      await button('AI 场景与语义搜索').click({ timeout: 3000 });
      await button('分析素材画面').click();
      const query = page.getByLabel('按画面语义搜索');
      await page.getByText('已分析 1 个镜头').waitFor();
      await query.fill('水下');
      await query.press('Enter');
      await page.getByText('没有关联画面，请换个描述。').waitFor();
      await query.fill('海边');
      await button('查找画面').click();
      await page.getByRole('button', { name: /定位镜头.*海边沙滩/ }).click();
      assert.deepEqual(await page.evaluate(() => window.visionJobs.map((job) => job.request.type)), [
        'scenes',
        'search',
        'search',
      ]);
      await page.locator('.monitor-deck').waitFor();
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('智能画面 · 未装模型也可逐帧手动取景，保存后复查轨迹不触发推理', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await inspectSubject(page, button);
      await button('智能横竖屏重构').click();
      await button('手动取景').click({ timeout: 2300 });
      await page.locator('.focus-preview input[aria-label="水平焦点"]:enabled').waitFor();
      const focus = page.getByLabel('水平焦点', { exact: true });
      await focus.press('ArrowRight');
      assert.equal(await focus.inputValue(), '50.1');
      await button('应用到当前时间线').click();
      await button('调整已有取景点').click();
      assert.equal(await focus.inputValue(), '50.1');
      await button('取消构图').click();
      assert.equal(await page.evaluate(() => window.visionJobs?.length ?? 0), 0);
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('智能画面 · 预览失败时不能直接应用或打点，取消后保留原稿', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await inspectSubject(page, button);
      await button('智能横竖屏重构').click();
      await button('分析构图').click();
      const player = page.locator('.focus-source video');
      await player.waitFor();
      await player.evaluate((el) => el.dispatchEvent(new Event('error')));
      assert.ok(await button('应用到当前时间线').isDisabled());
      assert.ok(await page.getByLabel('水平焦点', { exact: true }).isDisabled());
      await button('取消构图').click();
      assert.ok(await button('分析构图').isVisible());
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('主体抠图 · 重分析取消保留上次修补，已存蒙版有改动时不绑定旧轨迹', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      const group = await inspectSubject(page, button);
      await button('开始抠图').click();
      const paint = async () => {
        await button('放大复查').click();
        const dialog = page.getByRole('dialog', { name: '主体复查' });
        await dialog.getByRole('button', { name: '补回', exact: true }).click();
        await dialog.getByRole('img', { name: '放大画面' }).click({ position: { x: 4, y: 5 } });
        await button('返回检查器').click();
      };
      await paint();
      await page.evaluate(() => {
        window.deferSubject = true;
      });
      await group.getByRole('button', { name: '重新分析', exact: true }).click();
      await page.waitForFunction(() => !!window.continueSubject);
      await button('取消分析').click();
      await page.evaluate(() => {
        window.continueSubject();
        window.deferSubject = false;
      });
      await group.getByText(/已修补当前蒙版/).waitFor({ timeout: 2400 });
      await button('确认并保存蒙版').click();
      await paint();
      assert.ok(await button('从蒙版绑定轨迹').isDisabled());
      await button('取消修改').click();
      assert.ok(await button('从蒙版绑定轨迹').isEnabled());
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('智能画面 · 本地框选单人，取消后不接收迟到的结果', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      const group = await inspectSubject(page, button);
      await group.getByLabel('分割引擎').selectOption('local');
      await button('框选人像').click({ timeout: 2000 });
      await group.locator('canvas').first().focus();
      await page.keyboard.press('Home');
      await page.evaluate(() => {
        window.deferVision = true;
      });
      await button('开始抠图').click({ timeout: 3500 });
      await page.waitForFunction(() => !!window.finishVision);
      const request = await page.evaluate(() => window.visionJobs[0].request);
      assert.equal(request.detector, 'portrait');
      assert.ok(request.region.width > 0);
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.finishVision());
      await button('开始抠图').waitFor();
      assert.equal(await button('确认并保存蒙版').isVisible(), false);
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('智能画面 · 本地精细人像、重构预览、取消和确认生成独立时间线', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      const group = await inspectSubject(page, button);
      await group.getByLabel('分割引擎').selectOption('local');
      await button('开始抠图').click();
      await button('确认并保存蒙版').click({ timeout: 4000 });
      const section = page.getByRole('region', { name: '智能横竖屏重构' });
      await section.getByRole('button', { name: '智能横竖屏重构' }).click();
      await section.getByLabel('目标画幅').selectOption('9:16');
      const target = section.getByLabel('目标画幅');
      const row = await target.evaluate((element) => ({
        width: element.parentElement.clientWidth,
        height: element.parentElement.clientHeight,
        overflow: element.parentElement.scrollWidth - element.parentElement.clientWidth,
      }));
      assert.ok(row.height < 52 && row.overflow <= 1, JSON.stringify(row));
      await button('分析构图').click();
      await button('播放取景').click({ timeout: 3500 });
      await button('暂停取景').click({ timeout: 3500 });
      await page.setViewportSize({ width: 1180, height: 660 });
      await section.getByLabel('构图复查帧').press('Home');
      const focus = section.getByLabel('水平焦点', { exact: true });
      await focus.press('ArrowRight');
      assert.ok(Number(await focus.inputValue()) > 20);
      assert.ok(
        await section.locator('.auto-reframe').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      );
      await button('取消构图').click();
      await button('分析构图').click();
      await button('生成重构副本').click();
      await page
        .getByText(/重构 9:16/)
        .first()
        .waitFor();
      const jobs = await page.evaluate(() => window.visionJobs);
      assert.deepEqual(
        jobs.map((job) => job.request.type),
        ['subject', 'reframe', 'reframe']
      );
      assert.equal(jobs[0].allowDownload, true);
      assert.ok(jobs[1].request.mask);
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('主体抠图 · 画笔只改当前帧，撤销笔画不改已存工程，保留系统和模型入口', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      const group = await inspectSubject(page, button);
      const act = (name) => group.getByRole('button', { name, exact: true });
      assert.ok(await group.getByLabel('分割引擎').isVisible());
      await act('开始抠图').click();
      await act('放大复查').click();
      const dialog = page.getByRole('dialog', { name: '主体复查' });
      const canvas = dialog.getByRole('img', { name: '放大画面' });
      await dialog.getByRole('button', { name: '黑白蒙版' }).click();
      const original = await canvas.evaluate((el) => el.toDataURL());
      const brush = dialog.getByLabel('笔刷半径');
      assert.ok(await brush.evaluate((input) => input.parentElement.clientHeight <= input.clientHeight + 8));
      await dialog.getByRole('button', { name: '补回', exact: true }).click();
      await canvas.click({ position: { x: 4, y: 4 } });
      assert.notEqual(await canvas.evaluate((el) => el.toDataURL()), original);
      await dialog.getByRole('button', { name: '撤销笔画' }).click();
      assert.equal(await canvas.evaluate((el) => el.toDataURL()), original);
      await button('返回检查器').click();
      await act('取消修改').click();
      assert.ok(await act('开始抠图').isVisible());
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('主体抠图 · 取消分析丢弃迟到结果，逐帧复查后保存、重开和撤销', (t) =>
  exercise(
    t,
    async ({ page, button, open }) => {
      const group = await inspectSubject(page, button);
      const action = (name) => group.getByRole('button', { name, exact: true });
      await page.evaluate(() => {
        window.deferSubject = true;
      });
      await action('开始抠图').click();
      await page.waitForFunction(() => !!window.continueSubject);
      await action('取消分析').click();
      await page.evaluate(() => {
        window.deferSubject = false;
        window.continueSubject();
      });
      await action('开始抠图').click();
      await group.getByRole('img', { name: '逐帧主体蒙版预览' }).waitFor();
      assert.equal(await page.evaluate(() => window.subjectCalls.length), 13);
      assert.equal(
        await page.evaluate(() => window.savedDraft().timeline.clips[0].effects?.subjectMask),
        undefined
      );
      await action('复查第 11 帧').click();
      await group.getByText(/来源帧 11/).waitFor();
      await action('确认并保存蒙版').click();
      await page.waitForFunction(
        () => window.savedDraft().timeline.clips[0].effects?.subjectMask?.frames.length === 12
      );
      await button('撤销').click();
      await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.subjectMask);
      await button('重做').click();
      await page.waitForFunction(() => !!window.savedDraft().timeline.clips[0].effects?.subjectMask);
      await open();
      await inspectSubject(page, button);
      await action('移除已存蒙版').click();
      await action('取消移除').click();
      assert.equal(
        await page.evaluate(() => window.savedDraft().timeline.clips[0].effects.subjectMask.frames.length),
        12
      );
      await action('移除已存蒙版').click();
      await action('确认移除').click();
      await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.subjectMask);
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('主体抠图 · 低置信度逐帧复核前不能写入，未经确认不能绑定轨迹', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      const group = await inspectSubject(page, button);
      const action = (name) => group.getByRole('button', { name, exact: true });
      await page.evaluate(() => {
        window.unstableSubject = true;
      });
      await action('开始抠图').click();
      await group.getByText(/2 帧主体轮廓变化较大/).waitFor();
      assert.ok(await action('确认并保存蒙版').isDisabled());
      assert.ok(await action('绑定跟踪轨迹').isDisabled());
      await action('跳到待复核帧').click();
      await group.getByText(/来源帧 2/).waitFor();
      await action('确认此帧').click();
      assert.ok(await action('确认并保存蒙版').isDisabled());
      await group.getByText(/来源帧 3/).waitFor();
      await action('确认此帧').click();
      assert.ok(await action('绑定跟踪轨迹').isDisabled());
      await action('确认并保存蒙版').click();
      await page.waitForFunction(
        () => window.savedDraft().timeline.clips[0].effects?.subjectMask?.frames.length === 12
      );
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('主体抠图 · 物体选框、放大比较与复用已存蒙版的轨迹，取消不写入', (t) =>
  exercise(
    t,
    async ({ page, button, open }) => {
      const group = await inspectSubject(page, button);
      const act = (name) => group.getByRole('button', { name, exact: true });
      await act('框选物体').click();
      assert.ok(await act('开始抠图').isDisabled());
      const select = group.getByLabel('源画面框选');
      await select.focus();
      await select.press('Home');
      await act('开始抠图').click();
      await group.getByRole('img', { name: '逐帧主体蒙版预览' }).waitFor();
      const calls = await page.evaluate(() => window.subjectCalls);
      assert.deepEqual(calls[0], { mode: 'object', region: { x: 50, y: 50, width: 24, height: 24 } });
      assert.equal(calls.length, 12);
      await act('放大复查').click();
      const dialog = page.getByRole('dialog', { name: '主体复查' });
      const view = (name) => dialog.getByRole('button', { name, exact: true });
      await view('原片').click();
      await view('黑白蒙版').click();
      const large = dialog.getByRole('img', { name: '放大画面' });
      const controlsVisible = () =>
        view('下一帧').evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return button.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          );
        });
      assert.ok(await controlsVisible(), '初次放大时换帧控件必须可见');
      await page.waitForFunction(() => {
        const canvas = document.querySelector('dialog canvas[aria-label="放大画面"]');
        if (!canvas) return false;
        const ctx = canvas.getContext('2d');
        const subject = ctx.getImageData(
          Math.floor(canvas.width * 0.23),
          Math.floor(canvas.height * 0.3),
          1,
          1
        ).data;
        return subject[0] === 255 && subject[3] === 255 && ctx.getImageData(10, 10, 1, 1).data[0] === 0;
      });
      await view('下一帧').click();
      await dialog.getByText(/片内第 1 帧/).waitFor();
      await page.setViewportSize({ width: 700, height: 680 });
      await large.waitFor();
      assert.ok(await controlsVisible(), '窄屏放大时换帧控件必须可见');
      assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await page.setViewportSize({ width: 1360, height: 900 });
      await act('确认并保存蒙版').click();
      await page.waitForFunction(() => !!window.savedDraft().timeline.clips[0].effects?.subjectMask);
      await open();
      await inspectSubject(page, button);
      await act('从蒙版绑定轨迹').click();
      const binding = page.getByRole('dialog', { name: '绑定跟踪轨迹' });
      await binding.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await page.evaluate(() => window.subjectCalls.length), 12);
      assert.equal(
        await page.evaluate(() => window.savedDraft().timeline.clips[0].effects.regionMask),
        undefined
      );
      await act('从蒙版绑定轨迹').click();
      await binding.getByRole('button', { name: '应用到时间线', exact: true }).click();
      await page.waitForFunction(
        () => window.savedDraft().timeline.clips[0].effects?.regionMask?.mode === 'blur'
      );
      await button('撤销').click();
      await page.waitForFunction(
        () =>
          !window.savedDraft().timeline.clips[0].effects?.regionMask &&
          !!window.savedDraft().timeline.clips[0].effects?.subjectMask
      );
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('主体抠图 · 缺少画布滤镜时仍可预览真实羽化与局部模糊，调整只影响蒙版内像素', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.evaluate(() => {
        Object.defineProperty(CanvasRenderingContext2D.prototype, 'filter', {
          get: () => undefined,
          set: () => {},
          configurable: true,
        });
      });
      const group = await inspectSubject(page, button);
      const action = (name) => group.getByRole('button', { name, exact: true });
      await action('开始抠图').click();
      const canvas = group.getByRole('img', { name: '逐帧主体蒙版预览' });
      await canvas.waitFor();
      const feather = group.getByLabel('蒙版羽化数值', { exact: true });
      await feather.fill('64');
      await feather.press('Enter');
      const fringe = await canvas.evaluate((node) => {
        const ctx = node.getContext('2d');
        return [64, 82, 96, 195].map((x) => ctx.getImageData(x, 125, 1, 1).data[3]);
      });
      assert.ok(
        fringe[0] > 5 && fringe[0] < fringe[1] && fringe[1] < fringe[2] && fringe[2] < fringe[3],
        fringe.toString()
      );
      await selectDeliveryOption(page, '蒙版用途', '局部模糊');
      const pixels = await canvas.evaluate((node) => {
        const source = document.querySelector('canvas[aria-label="源画面框选"]');
        const data = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        const input = data(source),
          result = data(node);
        let before = 0,
          after = 0,
          difference = 0;
        for (let y = 99; y < 155; y++)
          for (let x = 132; x < 240; x++) {
            const at = (y * node.width + x) * 4;
            for (let c = 0; c < 3; c++) {
              // 一条被平滑的单调色阶仍有相同的总变化量，使用梯度能量衡量高频衰减。
              before += (input[at + c] - input[at + 4 + c]) ** 2;
              after += (result[at + c] - result[at + 4 + c]) ** 2;
              difference += Math.abs(result[at + c] - input[at + c]);
            }
          }
        return { before, after, difference, outside: result[2400] === input[2400] };
      });
      assert.ok(
        pixels.outside && pixels.difference > 0 && pixels.after < pixels.before * 0.55,
        JSON.stringify(pixels)
      );
      await action('取消修改').click();
      assert.equal(
        await page.evaluate(() => window.savedDraft().timeline.clips[0].effects?.subjectMask),
        undefined
      );
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('专业影像 · 调色、蒙版、运动与视频示波器入口可打开，蒙版和撤销写入同一片段', (t) =>
  exercise(t, async ({ page, button }) => {
    await page.locator('.editor-track-row.video .editor-track-clip').first().click();
    if (!(await page.locator('.clip-inspector').isVisible())) await button('片段属性').click();
    const panel = page.locator('.clip-inspector');
    const grade = panel.getByRole('region', { name: '调色与 LUT', exact: true });
    await grade.locator('button[aria-expanded]').first().click();
    await grade.getByRole('tab', { name: 'HSL', exact: true }).click();
    await panel.getByRole('region', { name: '运动跟踪与防抖' }).waitFor();
    await button('视频示波器').click();
    await page.keyboard.press('Escape');
    const mask = panel.getByRole('region', { name: '钢笔蒙版', exact: true });
    await mask.locator('button[aria-expanded]').first().click();
    await button('添加蒙版').click();
    await page.waitForFunction(
      () => window.savedDraft().timeline.clips[0].effects?.regionMask?.mode === 'blur'
    );
    await button('撤销').click();
    await page.waitForFunction(() => !window.savedDraft().timeline.clips[0].effects?.regionMask);
  }));

test('智能成片 · 中文要求先填表，选镜使用本机模型，复查和确认后才替换主轨，可撤销', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('AI 剪辑').click();
      await button('智能成片').click();
      await page.getByLabel('成片要求').fill('从「海边」剪成 2 秒高光，竖屏，标题「潮起」');
      await button('本机理解').click();
      assert.equal(await page.getByLabel('目标时长（秒）').inputValue(), '2');
      assert.equal(await page.getByLabel('成片画幅').inputValue(), '9:16');
      assert.equal(await page.evaluate(() => window.visionJobs?.length ?? 0), 0);
      await button('生成预览').click();
      await page.getByText('预览已就绪', { exact: true }).waitFor();
      const trial = await page.evaluate(() => window.storyTrial);
      assert.equal(trial.clips[0].duration, 60);
      assert.equal(trial.graphics[0].text, '潮起');
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips[0].duration), 300);
      await page.getByRole('button', { name: /查看候选镜头 1/ }).click();
      await button('应用成片方案').click();
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips[0].duration), 300);
      await button('应用成片方案').click();
      await button('确认').click();
      await page.waitForFunction(() => window.savedDraft().timeline.clips[0].duration === 60);
      assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
      await button('撤销').click();
      await page.waitForFunction(
        () =>
          window.savedDraft().timeline.clips[0].duration === 300 &&
          !window.savedDraft().timeline.graphics?.length
      );
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 300 }
  ));
test('智能成片 · 模型只填参数，窄窗可预演和放弃，不携带路径、字幕或存档', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await button('智能成片').click();
    await page.setViewportSize({ width: 1180, height: 650 });
    await page.getByLabel('成片要求').fill('用冷色调，片头写远山');
    await button('用模型理解').click();
    await button('确认').click();
    await page.waitForFunction(() => !!window.storyMessages);
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify(window.storyMessages)),
      /fixture|片头.mp4|这是开头|sample-project|asset_test/
    );
    await button('生成预览').click();
    await page.getByText('预览已就绪', { exact: true }).waitFor();
    assert.ok(await page.locator('.story-assistant').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await button('放弃方案').click();
    await button('返回对话').click();
    assert.equal(await page.evaluate(() => window.savedDraft().timeline.graphics), undefined);
    assert.equal(
      await page.evaluate(() => window.handled.filter((name) => name === 'complete_llm_edit').length),
      1
    );
  }));
test('智能成片 · 本机主体处理可取消，迟到的分析不得成为候选', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('AI 剪辑').click();
      await button('智能成片').click();
      await page.getByLabel('成片要求').fill('模糊背景');
      await button('本机理解').click();
      await page.evaluate(() => (window.deferVision = true));
      await button('生成预览').click();
      await page.waitForFunction(() => !!window.finishVision);
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        window.finishVision();
        window.deferVision = false;
      });
      await button('生成预览').click();
      await page.getByText('预览已就绪', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.storyTrial.clips[0].effects.subjectMask.inverted), true);
      assert.equal(await page.evaluate(() => window.visionJobs.length), 2);
      await button('放弃方案').click();
      assert.equal(
        await page.evaluate(() => window.savedDraft().timeline.clips[0].effects?.subjectMask),
        undefined
      );
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 12 }
  ));

test('智能成片 · 查找只显示匹配区间，在源监视器打开时不生成剪辑候选', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await page.setViewportSize({ width: 1760, height: 920 });
      await button('AI 剪辑').click();
      await button('智能成片').click();
      const question = page.getByLabel('成片要求');
      await question.fill('帮我找一下海边的镜头');
      await button('本机理解').click();
      assert.equal(await page.getByLabel('画面描述', { exact: true }).inputValue(), '海边');
      await button('查找镜头').click();
      await page.getByText('找到 1 处匹配').waitFor();
      assert.equal(await button('应用成片方案').count(), 0);
      await page.getByLabel('画面描述', { exact: true }).fill('海上的桥');
      await button('查找镜头').click();
      await page.getByText('找到 1 处匹配').waitFor();
      await page.locator('.story-shot').first().click();
      await page.locator('.monitor-deck').waitFor();
      assert.deepEqual(await page.evaluate(() => window.visionJobs.map((job) => job.request.type)), [
        'scenes',
        'search',
        'search',
      ]);
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips.length), 1);
      assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 300 }
  ));

test('智能成片 · 去掉画幅和调色后必须重新预览，再次预览不重复执行画面索引', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('AI 剪辑').click();
      await button('智能成片').click();
      await page.getByLabel('成片要求').fill('剪成 2 秒高光，竖屏，暖色调');
      await button('本机理解').click();
      await button('生成预览').click();
      await page.getByText('预览已就绪', { exact: true }).waitFor();
      await page.getByLabel('保留镜头 1').uncheck();
      assert.ok(await button('重新预览').isDisabled());
      await page.getByLabel('保留调色').uncheck();
      await page.getByLabel('保留画幅重构').uncheck();
      await page.getByLabel('保留镜头 1').check();
      assert.equal(await button('应用成片方案').count(), 0);
      await button('重新预览').click();
      await page.getByText('预览已就绪', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.storyTrial.width), 854);
      assert.equal(await page.evaluate(() => window.storyTrial.clips[0].effects?.look), undefined);
      assert.deepEqual(await page.evaluate(() => window.visionJobs.map((job) => job.request.type)), [
        'scenes',
        'reframe',
      ]);
      await button('放弃方案').click();
      await button('返回对话').click();
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips[0].duration), 300);
    },
    false,
    false,
    { sourceMonitor: true, subjectFrames: 300 }
  ));

test('智能成片 · 仅打开表单后切换时间线不被误判为待确认候选', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await button('智能成片').click();
    await button('缩小 AI 剪辑').click();
    await button('新建空白时间线').click();
    await page.getByRole('tab', { selected: true, name: '时间线 2' }).waitFor();
    assert.equal(await page.evaluate(() => window.visionJobs?.length ?? 0), 0);
  }));

test('智能成片 · 旧参数不会覆盖理解失败的新要求，手选可恢复且切换方式清除旧错误', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    await button('智能成片').click();
    const question = page.getByLabel('成片要求');
    await question.fill('竖屏版');
    await button('本机理解').click();
    assert.equal(await page.getByLabel('成片画幅').inputValue(), '9:16');
    await question.fill('不要竖屏');
    assert.ok(await button('生成预览').isDisabled());
    await button('本机理解').click();
    assert.ok(await button('生成预览').isDisabled());
    assert.equal(await page.evaluate(() => window.visionJobs?.length ?? 0), 0);
    await button('查找画面').click();
    await button('查找镜头').click();
    await page.getByRole('alert').filter({ hasText: '画面描述' }).waitFor();
    await button('包装与调音').click();
    assert.equal(await page.locator('.story-assistant [role="alert"]').count(), 0);
    await page.getByLabel('成片画幅').selectOption('4:5');
    assert.ok(await button('生成预览').isEnabled());
  }));

test('智能成片 · 平台竖屏快捷入口只预填写选项，返回对话保留原草稿', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    const draft = page.getByLabel('剪辑要求', { exact: true });
    await draft.fill('待定的台词');
    await button('快捷要求').click();
    await page.getByRole('button', { name: /平台竖屏版/ }).click();
    await page.getByLabel('成片画幅').waitFor();
    assert.equal(await page.getByLabel('成片画幅').inputValue(), '9:16');
    assert.ok(await button('生成预览').isEnabled());
    assert.equal(await page.evaluate(() => window.visionJobs?.length ?? 0), 0);
    assert.equal(await page.evaluate(() => window.handled.includes('complete_llm_edit')), false);
    await button('返回对话').click();
    assert.equal(await draft.inputValue(), '待定的台词');
  }));

test('智能成片 · 使用对话草稿并确认后释放保存和时间线切换，放弃预览仍保留草稿', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    const draft = page.getByLabel('剪辑要求', { exact: true });
    await draft.fill('标题「看海」');
    for (const confirmed of [false, true]) {
      await button('智能成片').click();
      assert.equal(await page.getByLabel('成片要求').inputValue(), '标题「看海」');
      await button('本机理解').click();
      await button('生成预览').click();
      await page.getByText('预览已就绪', { exact: true }).waitFor();
      if (!confirmed) {
        await button('放弃方案').click();
        await button('返回对话').click();
        assert.equal(await draft.inputValue(), '标题「看海」');
        continue;
      }
      await button('应用成片方案').click();
      await button('确认').click();
      await draft.waitFor();
    }
    assert.equal(await draft.inputValue(), '');
    await page.waitForFunction(() => window.savedDraft().timeline.graphics?.[0].text === '看海');
    await button('缩小 AI 剪辑').click();
    await button('新建空白时间线').click();
    await page.getByRole('tab', { selected: true, name: '时间线 2' }).waitFor();
  }));

test('智能成片 · 另填要求只消费当前用过的输入，不覆盖普通对话草稿', (t) =>
  exercise(t, async ({ page, button }) => {
    await button('AI 剪辑').click();
    const draft = page.getByLabel('剪辑要求', { exact: true });
    await draft.fill('保留此段原始要求');
    await button('智能成片').click();
    await page.getByLabel('成片要求').fill('标题「看海」');
    await button('本机理解').click();
    await button('生成预览').click();
    await page.getByText('预览已就绪', { exact: true }).waitFor();
    await button('应用成片方案').click();
    await button('确认').click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), '保留此段原始要求');
  }));

test('文稿删句 · 离线配乐导致候选无法合成时保留编辑器和原稿，可取消选中', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('文稿精剪').click();
      const mark = page.getByLabel('选择第 1 句', { exact: true });
      await mark.check();
      await button('剪掉选中').click();
      await page
        .getByText(/请重新关联缺失素材/)
        .first()
        .waitFor();
      assert.ok(await button('文稿精剪').isVisible());
      assert.ok(await mark.isChecked());
      assert.equal(await page.locator('.transcript-candidate').count(), 0);
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips[0].duration), 300);
      await mark.uncheck();
      assert.equal(await mark.isChecked(), false);
      assert.equal(await page.evaluate(() => window.handled.includes('save_editor_project')), false);
    },
    false,
    true,
    { offlineMusic: true }
  ));

test('文稿删句 · 全局两倍速显示成片时长，播放和保存仍使用准确的工程帧', (t) =>
  exercise(
    t,
    async ({ page, button }) => {
      await button('文稿精剪').click();
      await page.getByLabel('选择第 1 句', { exact: true }).check();
      await button('剪掉选中').click();
      const status = page.locator('.transcript-candidate');
      await status.waitFor();
      assert.match(await status.innerText(), /5\.00 秒 → 4\.00 秒/);
      assert.equal(await page.evaluate(() => window.savedDraft().timeline.clips[0].duration), 300);
      await button('应用删句').click();
      await page.getByText(/预计时长从 5\.00 秒变为 4\.00 秒/).waitFor();
      await button('确认').click();
      await page.waitForFunction(() => window.savedDraft().editing.captions.length === 1);
      const result = await page.evaluate(() => window.savedDraft());
      assert.deepEqual(
        result.timeline.clips.map((row) => [row.start, row.in, row.duration]),
        [
          [0, 0, 30],
          [30, 90, 210],
        ]
      );
      assert.deepEqual(
        [result.timeline.inFrame, result.timeline.outFrame, result.timeline.markers[0].frame],
        [30, 240, 60]
      );
      assert.equal(result.editing.captions[0].start, 1);
      assert.equal(result.editing.automation.points[0].speed, 2);
      await button('撤销').click();
      await page.waitForFunction(() => window.savedDraft().editing.captions.length === 2);
      const original = await page.evaluate(() => window.savedDraft().timeline);
      assert.deepEqual(
        [original.clips[0].duration, original.inFrame, original.outFrame, original.markers[0].frame],
        [300, 90, 300, 120]
      );
    },
    false,
    false,
    {
      range: {
        inFrame: 90,
        outFrame: 300,
        markers: [{ id: 'm1', frame: 120, label: '镜头', color: '#2F5FD0' }],
      },
      automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
    }
  ));
