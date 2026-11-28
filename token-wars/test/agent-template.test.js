/**
 * 沙盒导出的 Node bot 模板
 *
 * 用户点「Download Node bot」拿到的文件必须能直接跑：连接 /bot、接受邀请、
 * 每 tick 回一个动作，并且把邀请里的地图补进 state（线上 state 不含地图）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { renderAgentSource, renderPythonAgentSource } = require('../shared/agentTemplate');

const POLICY = 'function decide(state) { return { type: "idle" }; }';

function pythonBin() {
  for (const bin of ['python', 'python3']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'pipe' });
      return bin;
    } catch (_err) { /* try next */ }
  }
  return null;
}

const PY = pythonBin();

describe('renderAgentSource', () => {
  const src = renderAgentSource(POLICY);

  it('保留用户策略并补上 socket.io 连接骨架', () => {
    expect(src).toContain(POLICY);
    expect(src).toContain("require('socket.io-client')");
    expect(src).toContain('bot:match_invite');
    expect(src).toContain('bot:state');
    expect(src).toContain('bot:action');
    expect(src).toContain('BOT_TOKEN');
    expect(src).toContain('protocolVersion: PROTOCOL_VERSION');
  });

  it('把邀请地图合并进 state.map', () => {
    expect(src).toContain('decide({ ...state, map: mapInfo })');
  });

  it('模板本身是可解析的 JavaScript（去掉 shebang 后）', () => {
    const body = src.replace(/^#!.*\n/, '');
    expect(() => new Function(body)).not.toThrow();
  });

  it('空策略也能生成合法骨架（仅运行时报 decide 未定义）', () => {
    const empty = renderAgentSource('');
    expect(empty).toContain('bot:state');
    expect(() => new Function(empty.replace(/^#!.*\n/, ''))).not.toThrow();
  });
});

describe('renderPythonAgentSource', () => {
  const src = renderPythonAgentSource(POLICY);

  it('带有可运行的 socket.io 骨架与命名空间', () => {
    expect(src).toContain('import socketio');
    expect(src).toContain('namespace="/bot"');
    expect(src).toContain('namespaces=["/bot"]');
    expect(src).toContain('bot:match_invite');
    expect(src).toContain('bot:state');
    expect(src).toContain('bot:action');
    expect(src).toContain('BOT_TOKEN');
    expect(src).toContain('PROTOCOL_VERSION');
  });

  it('内置默认可打策略，导出即可参赛', () => {
    expect(src).toContain('def decide(state):');
    expect(src).toContain('"basic_attack"');
    expect(src).toContain('"token_burst"');
    expect(src).toContain('"shield"');
    expect(src).toContain('merged["map"] = map_info');
  });

  it('用户 JS 策略以注释形式保留，不会造成语法冲突', () => {
    expect(src).toContain('# function decide(state) { return { type: "idle" }; }');
    expect(src).not.toContain('\nfunction decide(state)');
  });

  it('空策略也能生成可解析的骨架', () => {
    const empty = renderPythonAgentSource('');
    expect(empty).toContain('def decide(state):');
    expect(empty).toContain('# (no policy was exported)');
  });

  it.skipIf(!PY)('生成的文件通过 py_compile 语法检查', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-py-'));
    const file = path.join(dir, 'token-wars-agent.py');
    try {
      fs.writeFileSync(file, src, 'utf8');
      execFileSync(PY, ['-m', 'py_compile', file], { stdio: 'pipe' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
