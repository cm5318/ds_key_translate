import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const readText = (rel) => readFileSync(join(root, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

test('manifest.json 是合法 JSON 且 MV3 字段齐全', () => {
  const manifest = readJson('manifest.json');
  assert.equal(manifest.manifest_version, 3);
  assert.ok(typeof manifest.name === 'string' && manifest.name.length > 0);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes('storage'));
  assert.ok(manifest.host_permissions.includes('https://api.deepseek.com/*'));

  assert.equal(manifest.background.service_worker, 'src/background.js');
  assert.equal(manifest.background.type, 'module');

  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ['<all_urls>']);
  // styles.js 先于 content.js 加载，把样式文本挂到 content script 的全局上
  assert.deepEqual(manifest.content_scripts[0].js, [
    'src/styles.js',
    'src/content.js',
    'src/page-styles.js',
    'src/page-core.js',
    'src/page-translate.js',
  ]);
  assert.equal(manifest.content_scripts[0].css, undefined);
  // 样式通过 adoptedStyleSheets 注入 shadow，不再暴露 web_accessible_resources
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.equal(existsSync(join(root, 'src/content.css')), false, 'content.css 已移除');

  assert.equal(manifest.options_ui.page, 'src/options.html');
  assert.ok(manifest.action, '应有 action');
  assert.equal(manifest.action.default_popup, 'src/popup.html', '点图标打开 popup 面板');
  assert.ok(manifest.action.default_icon, 'action 应有 default_icon');
  for (const size of ['16', '32', '48', '128']) {
    assert.ok(manifest.icons[size], `icons 应包含 ${size}`);
  }
});

test('manifest 引用的文件都存在', () => {
  const manifest = readJson('manifest.json');
  const files = [
    manifest.background.service_worker,
    manifest.options_ui.page,
    manifest.action.default_popup,
    ...manifest.content_scripts[0].js,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ];
  for (const file of files) {
    assert.ok(existsSync(join(root, file)), `${file} 应存在`);
  }
});

test('图标是有效的小体积 PNG', () => {
  const manifest = readJson('manifest.json');
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const [size, rel] of Object.entries(manifest.icons)) {
    const buf = readFileSync(join(root, rel));
    assert.ok(buf.length > 0 && buf.length < 32 * 1024, `${rel} 体积应合理`);
    assert.ok(buf.subarray(0, 8).equals(pngSig), `${rel} 应是 PNG`);
    assert.equal(buf.readUInt32BE(16), Number(size), `${rel} 宽度应为 ${size}`);
    assert.equal(buf.readUInt32BE(20), Number(size), `${rel} 高度应为 ${size}`);
  }
});

test('零第三方依赖、不加载远程脚本或 CDN', () => {
  const manifestText = readText('manifest.json');
  const manifestNoHost = manifestText.split('https://api.deepseek.com/*').join('');
  assert.ok(!/https?:\/\//.test(manifestNoHost), 'manifest 里不应有其它远程 URL');

  const pkg = readJson('package.json');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);

  const walk = (dir) => readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  for (const file of walk(join(root, 'src'))) {
    const text = readFileSync(file, 'utf8');
    const urls = text.match(/https?:\/\/[^\s'"`)]+/g) || [];
    for (const url of urls) {
      assert.ok(url.startsWith('https://api.deepseek.com'), `${file} 引用了远程地址 ${url}`);
    }
  }
});

test('不用 innerHTML 拼接内容，不用 eval', () => {
  for (const rel of [
    'src/content.js',
    'src/options.js',
    'src/background.js',
    'src/popup.js',
    'src/page-core.js',
    'src/page-styles.js',
    'src/page-translate.js',
  ]) {
    const text = readText(rel);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(text), `${rel} 不应使用 innerHTML 等`);
    assert.ok(!/\beval\s*\(|new Function\s*\(/.test(text), `${rel} 不应使用 eval`);
  }
});

test('options.html 不含内联脚本，也不加载远程资源', () => {
  const html = readText('src/options.html');
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), '不应有内联 <script>');
  assert.ok(/<script\s+src="options\.js"><\/script>/.test(html));
  assert.ok(!/<script[^>]+src=["']https?:/i.test(html), '不应加载远程脚本');
  assert.ok(!/<link[^>]+href=["']https?:/i.test(html), '不应加载远程样式');
});

test('popup.html 不含内联脚本，也不加载远程资源', () => {
  const html = readText('src/popup.html');
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), '不应有内联 <script>');
  assert.ok(/<script\s+src="popup\.js"><\/script>/.test(html));
  assert.ok(!/<script[^>]+src=["']https?:/i.test(html), '不应加载远程脚本');
  assert.ok(!/<link[^>]+href=["']https?:/i.test(html), '不应加载远程样式');
});

test('background 不打印日志', () => {
  const text = readText('src/background.js');
  assert.ok(!/console\.(log|info|warn|error)/.test(text), 'background 不应打印日志');
});
