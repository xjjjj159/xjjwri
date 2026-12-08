// 日记编辑器 - Netlify Function 后端
// 用 GitHub API 读写仓库，公网可访问、不依赖电脑。
// 需要两个环境变量：GITHUB_TOKEN 和 AUTH_KEY（访问密码）

const OWNER = 'xjjjj159';
const REPO = 'xjjwri';
const BRANCH = 'main';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Auth-Key',
  'Access-Control-Max-Age': '86400',
};

exports.handler = async function (event) {
  const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
  const AUTH_KEY = process.env.AUTH_KEY;

  function json(data, status) {
    return {
      statusCode: status || 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...CORS_HEADERS,
      },
      body: JSON.stringify(data),
    };
  }

  // CORS 预检
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  // 访问密码校验
  if ((event.headers['x-auth-key'] || '') !== AUTH_KEY) {
    return json({ error: '未授权' }, 401);
  }

  // GitHub API 封装
  async function gh(path, options) {
    options = options || {};
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const url = 'https://api.github.com/repos/' + OWNER + '/' + REPO + '/contents/' + encodedPath + '?ref=' + BRANCH;
    return await fetch(url, {
      method: options.method || 'GET',
      headers: {
        'Authorization': 'token ' + GITHUB_TOKEN,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'diary-editor-netlify',
        'Content-Type': 'application/json',
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  }

  // 读一个文件，返回 { sha, text }，不存在返回 null
  async function readText(path) {
    const res = await gh(path);
    if (res.status === 404) return null;
    const data = await res.json();
    return { sha: data.sha, text: Buffer.from(data.content, 'base64').toString('utf-8') };
  }

  // 从重写后的路径取动作名，如 /.netlify/functions/editor/search -> search
  const action = event.path.split('/').pop();

  try {
    // 搜索日记
    if (action === 'search' && event.httpMethod === 'GET') {
      const q = ((event.queryStringParameters && event.queryStringParameters.q) || '').trim().toLowerCase();
      const listRes = await gh('_posts');
      const list = listRes.ok ? await listRes.json() : [];
      const files = (Array.isArray(list) ? list : [])
        .filter((f) => f.type === 'file' && f.name.endsWith('.md'));

      const results = [];
      for (const f of files) {
        const info = await readText('_posts/' + f.name);
        if (!info) continue;
        const body = info.text.replace(/^---[\s\S]*?---/, '');
        const tm = info.text.match(/^title:\s*"?([^"\n]+)"?/m);
        const title = tm ? tm[1] : '无题';
        const dm = f.name.match(/^(\d{4}-\d{2}-\d{2})/);
        const date = dm ? dm[1] : '';

        if (!q) {
          results.push({ file: f.name.replace('.md', ''), title: title, date: date, excerpt: '' });
          continue;
        }
        const bl = body.toLowerCase();
        const tl = title.toLowerCase();
        if (bl.includes(q) || tl.includes(q)) {
          const idx = bl.indexOf(q);
          const start = Math.max(0, idx - 30);
          const excerpt = idx >= 0 ? '...' + body.substring(start, idx + q.length + 80) + '...' : '';
          results.push({ file: f.name.replace('.md', ''), title: title, date: date, excerpt: excerpt });
        }
      }
      results.sort((a, b) => b.file.localeCompare(a.file));
      return json(results);
    }

    // 发布日记
    if (action === 'publish' && event.httpMethod === 'POST') {
      const body = JSON.parse(event.body || '{}');
      const title = (body.title || '').trim() || '无题';
      const content = body.content || '';
      const date = body.date || '';

      let yy, mm, dd;
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const p = date.split('-');
        yy = p[0]; mm = p[1]; dd = p[2];
      } else {
        const now = new Date(Date.now() + 8 * 3600 * 1000); // 北京时间
        yy = String(now.getUTCFullYear());
        mm = String(now.getUTCMonth() + 1).padStart(2, '0');
        dd = String(now.getUTCDate()).padStart(2, '0');
      }

      const slug = title.replace(/\s+/g, '-');
      const filename = yy + '-' + mm + '-' + dd + '-' + slug + '.md';
      const frontmatter = '---\ntitle: "' + title + '"\ndate: ' + yy + '-' + mm + '-' + dd + ' 08:00:00\n---\n\n';

      const res = await gh('_posts/' + filename, {
        method: 'PUT',
        body: { message: '新日记: ' + title, content: Buffer.from(frontmatter + content, 'utf-8').toString('base64'), branch: BRANCH },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return json({ error: '发布失败: ' + (err.message || res.status) }, 500);
      }
      return json({ ok: true, file: filename, message: '发布成功！' });
    }

    // 删除日记
    if (action === 'delete' && event.httpMethod === 'DELETE') {
      const body = JSON.parse(event.body || '{}');
      const file = body.file;
      if (!file) return json({ error: '未指定文件' }, 400);
      const info = await readText('_posts/' + file + '.md');
      if (!info) return json({ error: '文件不存在' }, 404);
      const res = await gh('_posts/' + file + '.md', {
        method: 'DELETE',
        body: { message: '删除日记: ' + file, sha: info.sha, branch: BRANCH },
      });
      if (!res.ok) return json({ error: '删除失败: ' + res.status }, 500);
      return json({ ok: true, message: '已删除，正在发布...' });
    }

    // 上传图片（前端已转 base64）
    if (action === 'upload' && event.httpMethod === 'POST') {
      const body = JSON.parse(event.body || '{}');
      const image = body.image;
      if (!image) return json({ error: '没有图片' }, 400);
      const name = Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.jpg';
      const res = await gh('uploads/' + name, {
        method: 'PUT',
        body: { message: '上传图片: ' + name, content: image, branch: BRANCH },
      });
      if (!res.ok) return json({ error: '上传失败: ' + res.status }, 500);
      return json({ url: '/xjjwri/uploads/' + name });
    }

    // 关于页
    if (action === 'about' && event.httpMethod === 'GET') {
      const info = await readText('about.md');
      if (!info) return json({ content: '' });
      const m = info.text.match(/^---[\s\S]*?---\n?([\s\S]*)$/);
      return json({ content: m ? m[1].trim() : info.text.trim() });
    }
    if (action === 'about' && event.httpMethod === 'POST') {
      const body = JSON.parse(event.body || '{}');
      const content = body.content;
      if (content === undefined) return json({ error: '内容不能为空' }, 400);
      const info = await readText('about.md');
      const raw = info ? info.text : '';
      const fm = raw.match(/^---([\s\S]*?)---/);
      const frontmatter = fm ? '---' + fm[1] + '---\n\n' : '';
      const res = await gh('about.md', {
        method: 'PUT',
        body: { message: '更新关于页面', content: Buffer.from(frontmatter + content, 'utf-8').toString('base64'), sha: info ? info.sha : undefined, branch: BRANCH },
      });
      if (!res.ok) return json({ error: '保存失败: ' + res.status }, 500);
      return json({ ok: true, message: '关于页面已保存，正在发布...' });
    }

    return json({ error: '未知请求' }, 404);
  } catch (err) {
    return json({ error: '服务器错误: ' + err.message }, 500);
  }
};
