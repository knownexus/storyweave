import os
import json
import re
import tomllib
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/build_hosts.py'
# The template story.yaml, not the repo's own: a story repo fills its story.yaml in.
TEMPLATE_STORY = ROOT / 'tests/fixtures/story.yaml'
HAVE_NODE = shutil.which('node') is not None


class BuildHostsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copy(TEMPLATE_STORY, self.tmp / 'story.yaml')
        for name in ('hosts', 'skills', 'server'):
            src = ROOT / name
            if src.is_dir():
                shutil.copytree(src, self.tmp / name, ignore=shutil.ignore_patterns('node_modules', 'test'))
            else:
                shutil.copy(src, self.tmp / name)
        story = (self.tmp / 'story.yaml').read_text()
        story = story.replace('title: "TODO"', 'title: "The Lighthouse Keeper"').replace('slug: "todo"', 'slug: "lighthouse"')
        story = story.replace('owner: "TODO"', 'owner: "acme"').replace('name: "TODO"', 'name: "lighthouse-canon"')
        (self.tmp / 'story.yaml').write_text(story)
        self.out = self.tmp / 'out'

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def build(self, *extra):
        return subprocess.run([sys.executable, str(SCRIPT), '--root', str(self.tmp), '--out', str(self.out), *extra], capture_output=True, text=True)

    def test_builds_a_complete_plugin(self):
        r = self.build()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stderr, '', 'no TODO warning once story.yaml is filled in')
        plugin = self.out / 'claude-code'
        manifest = json.loads((plugin / '.claude-plugin/plugin.json').read_text())
        self.assertEqual(manifest['name'], 'lighthouse')
        self.assertIn('The Lighthouse Keeper', manifest['description'])
        mcp = json.loads((plugin / '.mcp.json').read_text())['mcpServers']['storyweave']
        self.assertEqual(mcp['env']['STORYWEAVE_REPO'], '${STORYWEAVE_REPO:-acme/lighthouse-canon}')
        self.assertEqual(mcp['env']['STORYWEAVE_CHECKPOINT_WRITES'], '${STORYWEAVE_CHECKPOINT_WRITES:-disabled}', 'writes default to off')
        self.assertNotIn('ghp_', json.dumps(mcp), 'no token is baked into the plugin')
        self.assertEqual(mcp['env']['STORYWEAVE_PLAN_SECRET'], '${STORYWEAVE_PLAN_SECRET:-}', 'plan secret passes through from the environment, never a default value')
        skill = (plugin / 'skills/storyweave/SKILL.md').read_text()
        self.assertTrue(skill.startswith('---\nname: storyweave\ndescription: '))
        self.assertIn('"The Lighthouse Keeper"', skill)
        for guide in ('bounded-turn', 'recovery', 'capture', 'auto-transcript', 'checkpoint-save', 'knowledge-boundaries', 'lore-authoring', 'source-adaptation', 'sync', 'transcript-retrieval'):
            self.assertTrue((plugin / f'skills/storyweave/{guide}.md').is_file(), guide)
            self.assertIn(f'({guide}.md)', skill)  # every guide is linked from the entry point
        for cmd in ('start', 'lookup', 'read', 'transcript', 'checkpoint', 'sync', 'index', 'adapt', 'plot', 'chapter'):
            text = (plugin / f'commands/{cmd}.md').read_text()
            self.assertTrue(text.startswith('---\ndescription: '), cmd)
        self.assertTrue((plugin / 'server/src/stdio.mjs').is_file())
        self.assertFalse((plugin / 'server/test').exists(), 'tests are not shipped')
        for f in plugin.rglob('*'):
            if f.is_file():
                self.assertNotIn('{{', f.read_text(), f)

    def test_fetch_log_hook_is_shipped_and_cannot_block(self):
        self.assertEqual(self.build().returncode, 0)
        hooks = json.loads((self.out / 'claude-code/hooks/hooks.json').read_text())['hooks']['PostToolUse']
        self.assertEqual(hooks[0]['matcher'], 'WebFetch')
        command = hooks[0]['hooks'][0]['command']
        # In a project without control/tools/log_fetch.py the hook must exit 0, never 2 (a blocking error).
        with tempfile.TemporaryDirectory() as empty:
            r = subprocess.run(['sh', '-c', command], env={**os.environ, 'CLAUDE_PROJECT_DIR': empty}, input='{}', capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_skill_only_promises_tools_that_exist(self):
        self.build()
        server_tools = set(re.findall(r"name: '([a-z_]+)'", (ROOT / 'server/src/tools.mjs').read_text()))
        text = ''.join(p.read_text() for p in (self.out / 'claude-code').rglob('*.md'))
        mentioned = set(re.findall(r'`([a-z]+_[a-z_]+)`', text)) & {
            'get_scene_context', 'continuity_lookup', 'capture_visible_tail', 'validate_draft', 'get_knowledge_context',
            'advance_transcript', 'prepare_checkpoint', 'save_checkpoint', 'prepare_handoff', 'render_character',
            'list_plot_points', 'update_plot_points', 'save_chapter', 'get_sync_status', 'save_scene_index', 'prepare_sync', 'save_sync', 'read_transcript'}
        self.assertEqual(mentioned - server_tools, set(), 'the skill names a tool the server does not provide')

    def test_guided_guides_ship_and_links_resolve(self):
        self.set_hosts()
        for host, sub in (('claude-code', 'claude-code'), ('chatgpt-codex', 'chatgpt-codex')):
            r = self.build('--host', host)
            self.assertEqual(r.returncode, 0, r.stderr)
            skill_dir = self.out / sub / 'skills/storyweave'
            for guide in ('guided-turn', 'plot-points', 'chapters'):
                self.assertTrue((skill_dir / f'guided/{guide}.md').is_file(), f'{host}: guided/{guide}.md')
            skill = (skill_dir / 'SKILL.md').read_text()
            self.assertIn('(guided/guided-turn.md)', skill, f'{host}: SKILL.md routes guided mode')
            self.assertIn('guided', skill.split('\n---\n', 1)[0], f'{host}: description mentions guided writing')
            for doc in [skill_dir / 'SKILL.md', *sorted((skill_dir / 'guided').glob('*.md'))]:
                for link in re.findall(r'\]\(([^)#\s]+\.md)(?:#[^)]*)?\)', doc.read_text()):
                    if '://' in link:
                        continue
                    self.assertTrue((doc.parent / link).resolve().is_file(), f'{host}: {doc.name} links to missing {link}')
            guided_text = ''.join(p.read_text() for p in (skill_dir / 'guided').glob('*.md'))
            for tool in ('get_scene_context', 'validate_draft', 'update_plot_points', 'list_plot_points', 'save_chapter'):
                self.assertIn(f'`{tool}`', guided_text, f'{host}: guided guides name {tool}')

    def set_hosts(self, app_id='asdk_app_abc123', website='https://lighthouse.example/'):
        story = (self.tmp / 'story.yaml').read_text()
        story = story.replace('app_id: null', f'app_id: {app_id}').replace('website_url: null', f'website_url: {website}')
        (self.tmp / 'story.yaml').write_text(story)

    def test_chatgpt_codex_bundle_with_and_without_app_id(self):
        r = self.build('--host', 'chatgpt-codex')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('app_id is not set', r.stderr)
        d = self.out / 'chatgpt-codex'
        self.assertFalse((d / '.app.json').exists(), 'no app association without an app id')
        plugin = json.loads((d / 'plugin.json').read_text())
        codex = json.loads((d / '.codex-plugin/plugin.json').read_text())
        self.assertNotIn('apps', plugin['extensions']['com.openai'])
        self.assertNotIn('apps', codex)
        self.assertEqual(codex['skills'], './skills')
        self.assertEqual(plugin['name'], codex['name'])
        self.assertEqual(plugin['extensions']['com.openai']['interface']['displayName'], 'The Lighthouse Keeper')
        self.assertNotIn('websiteURL', plugin['extensions']['com.openai']['interface'])
        self.set_hosts()
        r = self.build('--host', 'chatgpt-codex')
        self.assertEqual(r.stderr, '')
        self.assertEqual(json.loads((d / '.app.json').read_text()), {'apps': {'lighthouse': {'id': 'asdk_app_abc123'}}})
        plugin = json.loads((d / 'plugin.json').read_text())
        self.assertEqual(plugin['extensions']['com.openai']['apps'], './.app.json')
        self.assertEqual(json.loads((d / '.codex-plugin/plugin.json').read_text())['apps'], './.app.json')
        self.assertEqual(plugin['extensions']['com.openai']['interface']['websiteURL'], 'https://lighthouse.example/')
        skill_text = ''.join(p.read_text() for p in (d / 'skills').rglob('*.md'))
        self.assertNotIn('/storyweave:transcript', skill_text, 'Claude Code command names do not leak into the ChatGPT skill')
        self.assertIn('/storyweave:transcript', (self.out / 'claude-code/skills/storyweave/capture.md').read_text() if self.build().returncode == 0 else '')

    def test_worker_kit(self):
        r = self.build('--host', 'cloudflare-worker')
        self.assertEqual(r.returncode, 0, r.stderr)
        d = self.out / 'worker'
        cfg = tomllib.loads((d / 'wrangler.toml').read_text())
        self.assertEqual(cfg['name'], 'lighthouse-mcp')
        self.assertEqual(cfg['main'], 'src/worker.mjs')
        self.assertTrue((d / 'src/worker.mjs').is_file())
        self.assertTrue((d / 'src/owner-auth.mjs').is_file())
        self.assertIn('global_fetch_strictly_public', cfg['compatibility_flags'])
        self.assertIn('STORYWEAVE_MCP_RESOURCE', cfg['vars'])
        self.assertEqual(cfg['vars'], {'STORYWEAVE_MCP_RESOURCE': '', 'STORYWEAVE_REPO': 'acme/lighthouse-canon', 'STORYWEAVE_BRANCH': 'main', 'STORYWEAVE_CHECKPOINT_WRITES': 'disabled'})
        self.assertTrue((d / 'src/http.mjs').is_file())
        self.assertFalse((d / 'src/stdio.mjs').exists())
        self.assertNotIn('GITHUB_TOKEN =', (d / 'wrangler.toml').read_text().replace('wrangler secret put GITHUB_TOKEN', ''), 'no secret in the config')
        self.assertIn('acme/lighthouse-canon', (d / 'README.md').read_text())
        self.assertIn('STORYWEAVE_PLAN_SECRET', (d / 'README.md').read_text())
        self.assertIn('STORYWEAVE_PLAN_SECRET', (d / 'wrangler.toml').read_text())
        self.assertNotIn('STORYWEAVE_PLAN_SECRET =', (d / 'wrangler.toml').read_text(), 'the secret is never a var')

    def test_all_hosts_and_bad_host_config(self):
        self.set_hosts()
        r = self.build('--host', 'all')
        self.assertEqual(r.returncode, 0, r.stderr)
        for sub in ('claude-code', 'chatgpt-codex', 'worker'):
            self.assertTrue((self.out / sub).is_dir(), sub)
        story = (self.tmp / 'story.yaml').read_text()
        for old, new in (('app_id: asdk_app_abc123', 'app_id: "bad id"'), ('website_url: https://lighthouse.example/', 'website_url: http://x'),
                         ('compatibility_date: "2026-12-01"', 'compatibility_date: "soon"')):
            (self.tmp / 'story.yaml').write_text(story.replace(old, new))
            self.assertNotEqual(self.build('--host', 'all').returncode, 0, new)

    def test_multi_story_worker(self):
        shutil.copy(TEMPLATE_STORY, self.tmp / 'story.yaml')
        self.assertEqual(self.build('--host', 'cloudflare-worker').returncode, 0)
        worker = self.out / 'worker'
        self.assertEqual(tomllib.loads((worker / 'wrangler.toml').read_text())['vars']['STORYWEAVE_STORIES'], '{}')
        for module in ('stories', 'actions', 'owner-auth', 'worker'):
            self.assertTrue((worker / 'src' / (module + '.mjs')).is_file())

    @unittest.skipUnless(HAVE_NODE, 'node not installed')
    def test_worker_entry_runs_without_node_apis(self):
        self.build('--host', 'cloudflare-worker')
        script = (
            "import(process.argv[1]).then(async ({handleMcp,handleStatus}) => {"
            "const call = (path, init) => (path === '/mcp' ? handleMcp : handleStatus)(new Request('https://w.example' + path, init), {});"
            "const list = await (await call('/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})})).json();"
            "const status = await (await call('/status')).json();"
            "console.log(JSON.stringify({tools: list.result.tools.length, status: status.github}));})"
        )
        r = subprocess.run([shutil.which('node'), '-e', script, str(self.out / 'worker/src/http.mjs')], capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout), {'tools': 16, 'status': 'unavailable'})

    def test_unfilled_story_warns_but_builds(self):
        shutil.copy(TEMPLATE_STORY, self.tmp / 'story.yaml')
        r = self.build()
        self.assertEqual(r.returncode, 0)
        self.assertIn('TODO', r.stderr)
        manifest = json.loads((self.out / 'claude-code/.claude-plugin/plugin.json').read_text())
        self.assertEqual(manifest['name'], 'storyweave')

    def test_unsafe_story_values_are_rejected(self):
        for old, new in (('slug: "lighthouse"', 'slug: "Bad Slug"'), ('title: "The Lighthouse Keeper"', 'title: "Say \\"hi\\""')):
            story = (self.tmp / 'story.yaml').read_text()
            (self.tmp / 'story.yaml').write_text(story.replace(old, new))
            self.assertNotEqual(self.build().returncode, 0, new)
            (self.tmp / 'story.yaml').write_text(story)

    @unittest.skipUnless(HAVE_NODE, 'node not installed')
    def test_built_server_runs_standalone_and_fails_closed_unconfigured(self):
        self.build()
        server = self.out / 'claude-code/server/src/stdio.mjs'
        msgs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'get_scene_context', 'arguments': {}}},
        ]
        r = subprocess.run([shutil.which('node'), str(server)], input='\n'.join(json.dumps(m) for m in msgs) + '\n', capture_output=True, text=True, env={'PATH': '/usr/bin:/bin:/usr/local/bin'}, timeout=30)
        replies = [json.loads(line) for line in r.stdout.splitlines()]
        self.assertEqual([t['name'] for t in replies[0]['result']['tools']], ['get_scene_context', 'continuity_lookup', 'read_transcript', 'capture_visible_tail', 'get_sync_status', 'save_scene_index', 'prepare_sync', 'save_sync', 'prepare_checkpoint', 'save_checkpoint', 'get_knowledge_context', 'validate_draft', 'advance_transcript', 'list_plot_points', 'update_plot_points', 'save_chapter'])
        self.assertEqual(replies[1]['result']['structuredContent']['code'], 'CONFIG_REPO')


if __name__ == '__main__':
    unittest.main()
