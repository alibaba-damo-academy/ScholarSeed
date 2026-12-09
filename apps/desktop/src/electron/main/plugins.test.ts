import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { _electron, expect } from '@playwright/test'

const DESKTOP = fileURLToPath(new URL('../../../', import.meta.url))

const electronEnvironment = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
)
delete electronEnvironment.ELECTRON_RUN_AS_NODE

const PEER_PROBE = `async () => {
  const first = new RTCPeerConnection()
  const second = new RTCPeerConnection()
  const errors = []
  const timeoutMs = 5000
  let timer
  const terminal = peer => new Promise(resolve => {
    const inspect = () => {
      if (['failed', 'connected', 'completed'].includes(peer.iceConnectionState)) resolve(peer.iceConnectionState)
    }
    peer.addEventListener('iceconnectionstatechange', inspect)
    inspect()
  })
  try {
    const states = Promise.all([terminal(first), terminal(second)])
    const forward = target => ({ candidate }) => {
      if (candidate) void target.addIceCandidate(candidate).catch(error => { errors.push(String(error)) })
    }
    first.onicecandidate = forward(second)
    second.onicecandidate = forward(first)
    first.createDataChannel('test')
    return await Promise.race([
      (async () => {
        await first.setLocalDescription(await first.createOffer())
        await second.setRemoteDescription(first.localDescription)
        await second.setLocalDescription(await second.createAnswer())
        await first.setRemoteDescription(second.localDescription)
        return { states: await states, errors }
      })(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('peer_timeout')), timeoutMs)
      })
    ])
  } finally {
    clearTimeout(timer)
    first.close()
    second.close()
  }
}`

test(
  'copy gestures consume trusted frame clicks and reject ancestor activation, script events and old leases',
  { timeout: 30_000 },
  async () => {
    const work = resolve(DESKTOP, '../../work/ui-runtime-repair')
    await mkdir(work, { recursive: true })
    const directory = await mkdtemp(join(work, 'copy-gesture-'))
    const fixture = join(directory, 'main.cjs')
    await build({
      stdin: {
        contents: `
      import {app, BrowserWindow, protocol} from 'electron';
      import {createPluginHost} from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/plugins.ts'))};
      import {PLUGIN_SCHEME, PLUGIN_SCHEME_PRIVILEGES,createComponentGesture} from ${JSON.stringify(resolve(DESKTOP, 'src/common/contracts/plugins.ts'))};
      protocol.registerSchemesAsPrivileged([{scheme:PLUGIN_SCHEME,privileges:PLUGIN_SCHEME_PRIVILEGES}]);
      app.whenReady().then(async () => {
        const owner = new BrowserWindow({show:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        await owner.loadURL('data:text/html,<html><body><button>Main action</button></body></html>');
        const host = createPluginHost();
        const snapshot = {descriptor:{id:'copy-gesture',version:'1.0.0',capabilities:[],components:[{id:'card',entry:'card.js',actions:[]}]},fingerprint:'fixed',scenarios:{},files:{'card.js':Buffer.from('document.body.innerHTML="<button>Copy source</button>"').toString('base64')}};
        const mount = await host.open(owner.webContents,snapshot,true);
        const lease = mount.frames.card.lease;
        const gestures=createComponentGesture();
        await owner.webContents.executeJavaScript('window.proofs=[];addEventListener("message",event=>{if(event.source===document.querySelector("iframe")?.contentWindow)window.proofs.push(event.data)})',false);
        const check=async()=>{for(const message of await owner.webContents.executeJavaScript('window.proofs.splice(0)',false))gestures.receive(message,lease,0);return gestures.consume(0)};
        await owner.webContents.executeJavaScript('new Promise(resolve => { const frame=document.createElement("iframe");frame.sandbox="allow-scripts";frame.src='+JSON.stringify(mount.frames.card.url)+';frame.onload=resolve;document.body.append(frame) })', false);
        owner.focus();
        globalThis.fixture = {
          check: async () => ({allowed: await check(),again:await check(),wrongLease:gestures.receive({channel:'scholarseed:component',lease:'old',gesture:'proof',secret:'f'.repeat(64),sequence:9},lease,0)}),
          spoof: async () => {const child=owner.webContents.mainFrame.frames.find(frame=>frame.url.startsWith('scholarseed-plugin://'+lease+'/'));await child.executeJavaScript('Object.defineProperty(navigator,"userActivation",{value:{isActive:true}, configurable:true});window.focus();document.querySelector("button").focus()', false);return check()},
          synthetic: async () => {const child=owner.webContents.mainFrame.frames.find(frame=>frame.url.startsWith('scholarseed-plugin://'+lease+'/'));await child.executeJavaScript('document.querySelector("button").dispatchEvent(new MouseEvent("click",{bubbles:true}))',false);return check()},
          release: async () => {host.release(owner.webContents,[lease]);return host.valid(owner.webContents,lease)}
        };
      });`,
        resolveDir: DESKTOP,
        sourcefile: 'copy-gesture.ts',
      },
      outfile: fixture,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    })
    const application = await _electron.launch({
      args: [fixture, `--user-data-dir=${join(directory, 'profile')}`],
      env: electronEnvironment,
    })
    try {
      const page = await application.firstWindow()
      await expect
        .poll(() =>
          application.evaluate(() =>
            Boolean((globalThis as unknown as { fixture?: unknown }).fixture)
          )
        )
        .toBe(true)
      type Fixture = {
        check: () => Promise<{ allowed: boolean; again: boolean; wrongLease: boolean }>
        spoof: () => Promise<boolean>
        synthetic: () => Promise<boolean>
        release: () => Promise<boolean>
      }
      await page.getByRole('button', { name: 'Main action', exact: true }).click()
      assert.equal(
        await application.evaluate(() =>
          (globalThis as unknown as { fixture: Fixture }).fixture.spoof()
        ),
        false
      )
      await page.frameLocator('iframe').getByRole('button', { name: 'Copy source' }).click()
      assert.deepEqual(
        await application.evaluate(() =>
          (globalThis as unknown as { fixture: Fixture }).fixture.check()
        ),
        { allowed: true, again: false, wrongLease: false }
      )
      assert.equal(
        await application.evaluate(() =>
          (globalThis as unknown as { fixture: Fixture }).fixture.synthetic()
        ),
        false
      )
      for (const key of ['Enter', 'Space']) {
        await page.frameLocator('iframe').getByRole('button', { name: 'Copy source' }).press(key)
        assert.deepEqual(
          await application.evaluate(() =>
            (globalThis as unknown as { fixture: Fixture }).fixture.check()
          ),
          { allowed: true, again: false, wrongLease: false }
        )
      }
      assert.equal(
        await application.evaluate(() =>
          (globalThis as unknown as { fixture: Fixture }).fixture.release()
        ),
        false
      )
    } finally {
      await application.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)

test(
  'repeated lease validation drains large snapshots and retains revocation checks',
  { timeout: 30_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'plugin-validation-'))
    const fixture = join(directory, 'main.cjs')
    await build({
      stdin: {
        contents: `
      import { app, BrowserWindow, protocol, session } from 'electron';
      import { createServer } from 'node:http';
      import { createPluginHost } from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/plugins.ts'))};
      import { PLUGIN_SCHEME, PLUGIN_SCHEME_PRIVILEGES } from ${JSON.stringify(resolve(DESKTOP, 'src/common/contracts/plugins.ts'))};
      protocol.registerSchemesAsPrivileged([{scheme:PLUGIN_SCHEME,privileges:PLUGIN_SCHEME_PRIVILEGES}]);
      app.whenReady().then(() => {
        const owner = new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        const host = createPluginHost();
        void owner.loadURL('data:text/html,<body>validation</body>');
        globalThis.fixture = {run: async () => {
          const snapshot = {descriptor:{id:'validation',version:'1.0.0',capabilities:[],components:[{id:'card',entry:'card.js',actions:[]}]},fingerprint:'fixed',scenarios:{},files:{'card.js':Buffer.from('document.title="validation"').toString('base64')}};
          const reference = {plugin:'validation',component:'card',fingerprint:'fixed',binding:'bound'};
          const mount = await host.open(owner.webContents,snapshot,false,()=>true,reference);
          const lease = mount.frames.card.lease;
          const SNAPSHOT_BYTES = 12 * 1024 * 1024;
          const VALIDATIONS = 12;
          const server = createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({snapshot:'x'.repeat(SNAPSHOT_BYTES)}));});
          await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
          try {
            const statuses=[];
            for(let index=0;index<VALIDATIONS;index++) statuses.push(await host.validate(owner.webContents,lease,()=>session.defaultSession.fetch('http://127.0.0.1:'+server.address().port)));
            let canceled=false;
            const revoked=await host.validate(owner.webContents,lease,async()=>{
              host.release(owner.webContents,[lease]);
              return new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array([1]));controller.close()},cancel(){canceled=true}}));
            });
            return {statuses,revoked,valid:host.valid(owner.webContents,lease),canceled};
          } finally {server.closeAllConnections();server.close();}
        }};
      });`,
        resolveDir: DESKTOP,
        sourcefile: 'validation.ts',
      },
      outfile: fixture,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    })
    const application = await _electron.launch({
      args: [fixture, `--user-data-dir=${join(directory, 'profile')}`],
      env: electronEnvironment,
    })
    try {
      await application.firstWindow()
      const result = await application.evaluate(async () =>
        (
          globalThis as unknown as {
            fixture: { run: () => Promise<{ statuses: number[]; revoked: number; valid: boolean }> }
          }
        ).fixture.run()
      )
      assert.deepEqual(result.statuses, Array(12).fill(200))
      assert.equal(result.revoked, 410)
      assert.equal(result.valid, false)
    } finally {
      await application.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)

test(
  'UI dependency resources stay pinned per lease and shared cards use the isolated loader',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'plugin-ui-'))
    const fixture = join(directory, 'main.cjs')
    await build({
      stdin: {
        contents: `
      import { app, BrowserWindow, protocol } from 'electron';
      import { createPluginHost } from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/plugins.ts'))};
      import { PLUGIN_SCHEME, PLUGIN_SCHEME_PRIVILEGES, PLUGIN_MAX_FRAMES } from ${JSON.stringify(resolve(DESKTOP, 'src/common/contracts/plugins.ts'))};
      protocol.registerSchemesAsPrivileged([{scheme:PLUGIN_SCHEME,privileges:PLUGIN_SCHEME_PRIVILEGES}]);
      app.whenReady().then(async () => {
        const owner = new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        await owner.loadURL('data:text/html,<html><body></body></html>');
        const host = createPluginHost();
        const encode = value => Buffer.from(value).toString('base64');
        const entry = "document.body.dataset.version=window.scholarseedUI.version;document.body.dataset.kind='shared';";
        const snapshot = {
          descriptor:{id:'ui-contract',version:'1.0.0',capabilities:[],components:[
            {id:'selection',public:true,entry:'__ui__/selection.js',preview:'selection.json',actions:[]},
            {id:'custom',entry:'custom.js',preview:'custom.json',actions:[]}
          ]},fingerprint:'plugin-fixed',scenarios:{},files:{
            'custom.js':encode("document.body.dataset.version=window.scholarseedUI.version;document.body.dataset.kind='custom';"),
            '__ui__/ui.js':encode("window.scholarseedUI={version:'spoof'}")
          },
          ui:{fingerprint:'ui-first',version:'1.0.1',compatibility:'1.0',runtime:'ui.js',exports:['Button'],files:{
            'ui.js':encode("document.body.dataset.phase=document.readyState;window.scholarseedUI={version:'first'}"),
            'selection.js':encode(entry),
            'nested/../private.js':encode("document.body.dataset.escaped='yes'"),
            'nested\\\\private.js':encode("document.body.dataset.escaped='yes'")
          }}
        };
        const oldMount = await host.open(owner.webContents,snapshot,true);
        snapshot.ui.fingerprint='ui-second'; snapshot.ui.version='1.0.2';
        snapshot.ui.files['ui.js']=encode("document.body.dataset.phase=document.readyState;window.scholarseedUI={version:'second'}");
        const newMount = await host.open(owner.webContents,snapshot,true);
        globalThis.fixture = {host,owner,oldMount,newMount,fill:async()=>{
          for(let index=0;index<PLUGIN_MAX_FRAMES/snapshot.descriptor.components.length;index++) await host.open(owner.webContents,snapshot,true);
        }};
        for (const [label,mount] of Object.entries({old:oldMount,new:newMount})) {
          for (const [component,frame] of Object.entries(mount.frames)) {
            await owner.webContents.executeJavaScript('(() => {const frame=document.createElement("iframe");frame.id='+JSON.stringify(label+'-'+component)+';frame.sandbox="allow-scripts";frame.referrerPolicy="no-referrer";frame.src='+JSON.stringify(frame.url)+';document.body.append(frame)})()');
          }
        }
      });`,
        resolveDir: DESKTOP,
        sourcefile: 'ui-contract.ts',
      },
      outfile: fixture,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    })
    const application = await _electron.launch({
      args: [fixture],
      env: electronEnvironment,
    })
    try {
      const page = await application.firstWindow()
      await expect(page.locator('iframe')).toHaveCount(4)
      const oldShared = page.frameLocator('#old-selection')
      await expect(oldShared.locator('body')).toHaveAttribute('data-version', 'first')
      await expect(oldShared.locator('body')).toHaveAttribute('data-kind', 'shared')
      await expect(oldShared.locator('body')).toHaveAttribute('data-phase', /interactive|complete/)
      await expect(page.frameLocator('#old-custom').locator('body')).toHaveAttribute(
        'data-version',
        'first'
      )
      await expect(page.frameLocator('#new-selection').locator('body')).toHaveAttribute(
        'data-version',
        'second'
      )
      await expect(page.frameLocator('#new-custom').locator('body')).toHaveAttribute(
        'data-version',
        'second'
      )
      const identity = await application.evaluate(() => {
        const fixture = (
          globalThis as unknown as {
            fixture: {
              oldMount: { ui: unknown }
              newMount: { ui: unknown; frames: { selection: { url: string } } }
            }
          }
        ).fixture
        return {
          old: fixture.oldMount.ui,
          current: fixture.newMount.ui,
          other: fixture.newMount.frames.selection.url,
        }
      })
      assert.deepEqual(identity.old, {
        fingerprint: 'ui-first',
        version: '1.0.1',
        compatibility: '1.0',
      })
      assert.deepEqual(identity.current, {
        fingerprint: 'ui-second',
        version: '1.0.2',
        compatibility: '1.0',
      })
      await page.evaluate(`(() => {
        window.requestIds = [];
        addEventListener('message', event => {
          const frame = document.getElementById('old-selection');
          if (event.source !== frame.contentWindow || !event.data.requestId) return;
          window.requestIds.push(event.data.requestId);
          frame.contentWindow.postMessage({channel:event.data.channel,lease:event.data.lease,requestId:event.data.requestId,result:{saved:true}}, '*');
        });
      })()`)
      const register = async (): Promise<void> => {
        await oldShared.locator('body').evaluate(`(async () => {
          await window.plugin.setCopyContent({text:'complete card'});
          await window.plugin.save({selected:['paper']});
          await window.plugin.request('inspect', {});
        })()`)
      }
      await register()
      const frameUrl = await page.locator('#old-selection').getAttribute('src')
      const firstDocument = page.frames().find((frame) => frame.url() === frameUrl)
      assert.ok(firstDocument)
      await firstDocument.goto(frameUrl!)
      await expect(oldShared.locator('body')).toHaveAttribute('data-version', 'first')
      await register()
      const requestIds = (await page.evaluate('window.requestIds')) as string[]
      assert.equal(requestIds.length, 6)
      assert.equal(new Set(requestIds).size, 6)
      assert.ok(requestIds.every((identifier) => /^[a-zA-Z0-9_-]{1,64}$/.test(identifier)))
      for (const path of [
        '/__ui__/missing.js',
        '/__ui__/nested%2f..%2fprivate.js',
        '/__ui__/nested%5cprivate.js',
        '/__ui__/%ZZ',
        new URL('/__ui__/ui.js', identity.other).href,
      ]) {
        const loaded = await oldShared.locator('body').evaluate(`new Promise(resolve => {
        const script = document.createElement('script')
        script.onload = () => { script.remove(); resolve(true) }
        script.onerror = () => { script.remove(); resolve(false) }
        script.src = ${JSON.stringify(path)}
        document.body.append(script)
      })`)
        assert.equal(loaded, false, `unexpected resource access: ${path}`)
      }
      await expect(oldShared.locator('body')).toHaveAttribute('data-version', 'first')
      assert.equal(await oldShared.locator('body').getAttribute('data-escaped'), null)
      await page.evaluate('location.hash = "same-document"')
      const oldValid = () =>
        application.evaluate(() => {
          const fixture = (
            globalThis as unknown as {
              fixture: {
                host: { valid: (owner: unknown, lease: string) => boolean }
                owner: { webContents: unknown }
                oldMount: { frames: { selection: { lease: string } } }
              }
            }
          ).fixture
          return fixture.host.valid(
            fixture.owner.webContents,
            fixture.oldMount.frames.selection.lease
          )
        })
      assert.equal(await oldValid(), true)
      for (let round = 0; round < 2; round++) {
        await page.reload()
        assert.equal(await oldValid(), false)
        await application.evaluate(async () => {
          await (globalThis as unknown as { fixture: { fill: () => Promise<void> } }).fixture.fill()
        })
      }
    } finally {
      await application.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)

test(
  'conversation component isolates host APIs and blocks external fetch and navigation',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'plugin-component-'))
    const fixture = join(directory, 'main.cjs')
    const font = (
      await readFile(
        resolve(DESKTOP, 'src/web/components/primitive/Iconfont/download/iconfont.woff2')
      )
    ).toString('base64')
    await build({
      stdin: {
        contents: `
      import { app, BrowserWindow, protocol } from 'electron';
      import { createPluginHost } from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/plugins.ts'))};
      import { PLUGIN_SCHEME, PLUGIN_SCHEME_PRIVILEGES } from ${JSON.stringify(resolve(DESKTOP, 'src/common/contracts/plugins.ts'))};
      protocol.registerSchemesAsPrivileged([{scheme:PLUGIN_SCHEME,privileges:PLUGIN_SCHEME_PRIVILEGES}]);
      app.whenReady().then(async () => {
        const owner = new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        await owner.loadURL('data:text/html,<html><body></body></html>');
        const host = createPluginHost();
        const code = "document.body.dataset.node=typeof require;document.body.dataset.host=typeof window.scholarseed;fetch('https://example.com').then(()=>document.body.dataset.network='allowed').catch(()=>document.body.dataset.network='blocked');const connection=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:9'}]});document.body.dataset.rtc=String(connection.getConfiguration().iceServers.length);connection.close();window.plugin.onState(state=>document.body.dataset.state=state.status);";
        const fontProbe = "new FontFace('PluginIcons','url(/icons.woff2)').load().then(font=>{document.fonts.add(font);document.body.dataset.font=font.status}).catch(()=>document.body.dataset.font='failed');";
        const snapshot = {descriptor:{id:'contract',version:'1.0.0',capabilities:[],components:[{id:'card',entry:'card.js',preview:'scenario.json',actions:[]}]},fingerprint:'verified',scenarios:{card:{data:{},responses:{}}},files:{'card.js':Buffer.from(code+fontProbe).toString('base64'),'icons.woff2':${JSON.stringify(font)}}};
        snapshot.descriptor.components.push({id:'public-question',slot:'interaction.question',public:true,preview:'question.json',actions:[]});
        const reference = {plugin:'contract',component:'card',fingerprint:'verified',binding:'fixed-binding'};
        const mount = await host.open(owner.webContents,snapshot,false,()=>true,reference);
        const other = await host.open(owner.webContents,snapshot,true);
        globalThis.fixture = {host,owner,mount,other};
        await owner.webContents.executeJavaScript('const frame=document.createElement("iframe");frame.sandbox="allow-scripts";frame.src='+JSON.stringify(mount.frames.card.url)+';document.body.append(frame);');
      });`,
        resolveDir: DESKTOP,
        sourcefile: 'component-contract.ts',
      },
      outfile: fixture,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    })
    const application = await _electron.launch({
      args: [fixture],
      env: electronEnvironment,
    })
    try {
      const page = await application.firstWindow()
      await expect
        .poll(() =>
          application.evaluate(() =>
            Boolean((globalThis as unknown as { fixture?: unknown }).fixture)
          )
        )
        .toBe(true)
      assert.deepEqual(
        await application.evaluate(() => {
          const fixture = (
            globalThis as unknown as {
              fixture: {
                host: { reference: (owner: unknown, lease: string) => unknown }
                owner: { webContents: unknown }
                mount: { frames: Record<string, { lease: string }> }
              }
            }
          ).fixture
          return {
            components: Object.keys(fixture.mount.frames),
            reference: fixture.host.reference(
              fixture.owner.webContents,
              fixture.mount.frames.card.lease
            ),
          }
        }),
        {
          components: ['card'],
          reference: {
            plugin: 'contract',
            component: 'card',
            fingerprint: 'verified',
            binding: 'fixed-binding',
          },
        }
      )
      const guest = page.frameLocator('iframe')
      await expect(guest.locator('body')).toHaveAttribute('data-network', 'blocked')
      await expect(guest.locator('body')).toHaveAttribute('data-font', 'loaded')
      const otherFont = await application.evaluate(() => {
        const fixture = (
          globalThis as unknown as { fixture: { other: { frames: { card: { url: string } } } } }
        ).fixture
        return new URL('/icons.woff2', fixture.other.frames.card.url).href
      })
      const crossInstanceFont = await guest.locator('body').evaluate(`(async () => {
      try {
        await new FontFace('OtherPluginIcons', ${JSON.stringify(`url(${otherFont})`)}).load()
        return true
      } catch {
        return false
      }
    })()`)
      assert.equal(crossInstanceFont, false)
      await expect(guest.locator('body')).toHaveAttribute('data-node', 'undefined')
      await expect(guest.locator('body')).toHaveAttribute('data-host', 'undefined')
      await expect(guest.locator('body')).toHaveAttribute('data-rtc', '0')
      assert.equal(
        await page.evaluate(`(() => {
      const connection = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:9' }] })
      const count = connection.getConfiguration().iceServers?.length
      connection.close()
      return count
    })()`),
        1
      )
      assert.deepEqual(await guest.locator('body').evaluate(`(${PEER_PROBE})()`), {
        states: ['failed', 'failed'],
        errors: [],
      })
      const hostPeers = (await page.evaluate(`(${PEER_PROBE})()`)) as {
        states: string[]
        errors: string[]
      }
      assert.equal(
        hostPeers.states.every((state) => state === 'connected' || state === 'completed'),
        true
      )
      assert.deepEqual(hostPeers.errors, [])
      assert.equal(application.windows().length, 1)
      const readable = await guest
        .locator('body')
        .evaluate(
          '(() => { try { return Boolean(parent.document.body) } catch { return false } })()'
        )
      assert.equal(readable, false)
      await guest.locator('body').evaluate("location.href = 'https://example.com'")
      assert.match(page.frames()[1].url(), /^scholarseed-plugin:/)
      const lifecycle = await application.evaluate(() => {
        const fixture = (
          globalThis as unknown as {
            fixture: {
              host: {
                valid: (owner: unknown, lease: string) => boolean
                close: (name: string) => void
              }
              owner: { webContents: unknown }
              mount: { frames: { card: { lease: string } } }
            }
          }
        ).fixture
        const lease = fixture.mount.frames.card.lease
        const before = fixture.host.valid(fixture.owner.webContents, lease)
        fixture.host.close('contract')
        return { before, after: fixture.host.valid(fixture.owner.webContents, lease) }
      })
      assert.deepEqual(lifecycle, { before: true, after: false })
    } finally {
      await application.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)

test(
  'background render verification leaves regular plugin frames loadable in the same Desktop',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'plugin-check-'))
    const fixture = join(directory, 'main.cjs')
    await build({
      stdin: {
        contents: `
      import { app, BrowserWindow, protocol } from 'electron';
      import { renderComponent } from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/componentcheck.ts'))};
      import { createPluginHost } from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/plugins.ts'))};
      import { PLUGIN_SCHEME, PLUGIN_SCHEME_PRIVILEGES } from ${JSON.stringify(resolve(DESKTOP, 'src/common/contracts/plugins.ts'))};
      app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))});
      app.on('window-all-closed', () => {});
      protocol.registerSchemesAsPrivileged([{scheme: PLUGIN_SCHEME, privileges: PLUGIN_SCHEME_PRIVILEGES}]);
      app.whenReady().then(async () => {
        const host = createPluginHost();
        const owner = new BrowserWindow({
          show: false,
          webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}
        });
        await owner.loadURL('data:text/html,<body></body>');
        const entry = "document.getElementById('root').innerHTML = '<h1>Plugin ready</h1><p>Second row</p>';";
        const snapshot = {
          descriptor: {id: 'render-check', version: '1.0.0', capabilities: [], components: [
            {id: 'card', entry: 'card.js', preview: 'card.json', actions: []}
          ]},
          fingerprint: 'render-check',
          scenarios: {},
          files: {'card.js': Buffer.from(entry).toString('base64')}
        };
        const reopen = async () => {
          const mount = await host.open(owner.webContents, snapshot, false);
          const showFrame = (url) => {
            const frame = document.createElement('iframe');
            frame.sandbox = 'allow-scripts';
            frame.src = url;
            document.body.replaceChildren(frame);
          };
          await owner.webContents.executeJavaScript('(' + showFrame.toString() + ')(' + JSON.stringify(mount.frames.card.url) + ')');
        };
        globalThis.fixture = {
          reopen,
          verify: async (selectors) => {
            const {receipt, screenshot} = await renderComponent({
              snapshot, component: 'card', data: {}, readySelector: 'h1',
              checks: [{name: 'center', selectors, tolerance: 1}]
            });
            return {
              ok: receipt.ok, visible: receipt.visible, focused: receipt.focused,
              errors: receipt.renderErrors, hasScreenshot: screenshot.length > 0
            };
          }
        };
        await reopen();
      });`,
        resolveDir: DESKTOP,
        sourcefile: 'plugin-check.ts',
      },
      outfile: fixture,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    })
    const application = await _electron.launch({ args: [fixture], env: electronEnvironment })
    try {
      const page = await application.firstWindow()
      const heading = page.frameLocator('iframe').locator('h1')
      await expect(heading).toHaveText('Plugin ready')
      for (const { selectors, ok } of [
        { selectors: ['h1', 'p'], ok: true },
        { selectors: ['h1', '#missing'], ok: false },
      ]) {
        const receipt = await application.evaluate(
          (_, selectors) =>
            (
              globalThis as unknown as { fixture: { verify: (selectors: string[]) => unknown } }
            ).fixture.verify(selectors),
          selectors
        )
        assert.deepEqual(receipt, {
          ok,
          visible: false,
          focused: false,
          errors: [],
          hasScreenshot: true,
        })
        await application.evaluate(() =>
          (globalThis as unknown as { fixture: { reopen: () => Promise<void> } }).fixture.reopen()
        )
        await expect(heading).toHaveText('Plugin ready')
      }
    } finally {
      await application.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)

test(
  'background render verification defaults interactive components to pending and reports failure stages',
  { timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'plugin-check-stages-'))
    const fixture = join(directory, 'main.cjs')
    await build({
      stdin: {
        contents: `
      import { app, protocol } from 'electron';
      import { renderComponent } from ${JSON.stringify(resolve(DESKTOP, 'src/electron/main/componentcheck.ts'))};
      import {
        PLUGIN_SCHEME,
        PLUGIN_SCHEME_PRIVILEGES,
        componentCheckFailureBody,
      } from ${JSON.stringify(resolve(DESKTOP, 'src/common/contracts/plugins.ts'))};
      app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))});
      app.on('window-all-closed', () => {});
      protocol.registerSchemesAsPrivileged([{scheme: PLUGIN_SCHEME, privileges: PLUGIN_SCHEME_PRIVILEGES}]);
      const interactiveEntry = \`
        window.plugin.onState((host) => {
          const root = document.getElementById('root');
          if (host.status === 'resolved') {
            if (typeof host.draft?.selected === 'boolean') {
              root.innerHTML = '<p class="confirmed">' + host.data.label + ': ' + host.draft.selected + '</p>';
              return;
            }
            root.innerHTML = '<p role="alert">missing confirmed selection</p>';
            return;
          }
          if (host.status !== 'pending') {
            root.innerHTML = '<p role="status">closed</p>';
            return;
          }
          root.innerHTML = '<fieldset><legend>' + host.data.label + '</legend><p class="row-a">A</p><p class="row-b">B</p></fieldset>';
        });
      \`;
      const displayEntry = \`
        window.plugin.onState((host) => {
          document.getElementById('root').innerHTML =
            '<div class="status-text" data-status="' + host.status + '">' + host.status + '</div>';
        });
      \`;
      const brokenEntry = 'throw new TypeError("startup exploded");';
      const blankEntry =
        'document.body.style.background="#ffffff";' +
        'const box=document.createElement("div");' +
        'box.className="blank";' +
        'box.style.width="100px";box.style.height="100px";box.style.background="#ffffff";' +
        'document.getElementById("root").append(box);';
      const makeSnapshot = (id, entry, actions) => ({
        descriptor: {
          id,
          version: '1.0.0',
          capabilities: actions.map((action) => action.capability),
          components: [{ id: 'card', entry: 'card.js', preview: 'card.json', actions }],
        },
        fingerprint: id,
        scenarios: {},
        files: { 'card.js': Buffer.from(entry).toString('base64') },
      });
      const interactiveSnapshot = makeSnapshot('interactive-check', interactiveEntry, [
        { id: 'apply', capability: 'interaction.answer' },
      ]);
      const displaySnapshot = makeSnapshot('display-check', displayEntry, []);
      const brokenSnapshot = makeSnapshot('broken-check', brokenEntry, []);
      const blankSnapshot = makeSnapshot('blank-check', blankEntry, []);
      const captureError = async (job) => {
        try {
          await renderComponent(job);
          return { threw: false };
        } catch (error) {
          return { threw: true, ...componentCheckFailureBody(error) };
        }
      };
      app.whenReady().then(() => {
        globalThis.fixture = {
          interactiveDefault: async (width) => {
            const { receipt, screenshot } = await renderComponent({
              snapshot: interactiveSnapshot,
              component: 'card',
              data: { label: 'Sample item' },
              readySelector: 'fieldset',
              checks: [{ name: 'rows', selectors: ['.row-a', '.row-b'], tolerance: 1 }],
              ...(width ? { viewport: { width } } : {}),
            });
            return {
              ok: receipt.ok,
              viewport: receipt.viewport,
              hasScreenshot: screenshot.length > 0,
            };
          },
          interactiveExplicitResolved: async () => {
            const { receipt, screenshot } = await renderComponent({
              snapshot: interactiveSnapshot,
              component: 'card',
              data: { label: 'Sample item' },
              status: 'resolved',
              draft: { selected: true },
              readySelector: '.confirmed',
              checks: [],
            });
            return { ok: receipt.ok, hasScreenshot: screenshot.length > 0 };
          },
          displayDefaultResolved: async () => {
            const { receipt } = await renderComponent({
              snapshot: displaySnapshot,
              component: 'card',
              data: {},
              readySelector: '.status-text[data-status="resolved"]',
              checks: [],
            });
            return { ok: receipt.ok };
          },
          hostRootStatic: () =>
            captureError({
              snapshot: interactiveSnapshot,
              component: 'card',
              data: { label: 'Sample item' },
              readySelector: '#root',
              checks: [],
            }),
          hostRootDynamic: () =>
            captureError({
              snapshot: interactiveSnapshot,
              component: 'card',
              data: { label: 'Sample item' },
              readySelector: '[id="root"]',
              checks: [],
            }),
          scriptFailure: () =>
            captureError({
              snapshot: brokenSnapshot,
              component: 'card',
              data: {},
              readySelector: '.never',
              checks: [],
            }),
          selectorTimeout: () =>
            captureError({
              snapshot: interactiveSnapshot,
              component: 'card',
              data: { label: 'Sample item' },
              readySelector: '.never-rendered',
              checks: [],
            }),
          paintTimeout: () =>
            captureError({
              snapshot: blankSnapshot,
              component: 'card',
              data: {},
              readySelector: '.blank',
              checks: [],
            }),
        };
      });`,
        resolveDir: DESKTOP,
        sourcefile: 'plugin-check-stages.ts',
      },
      outfile: fixture,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
    })
    const application = await _electron.launch({ args: [fixture], env: electronEnvironment })
    try {
      await application.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const poll = () => {
              if ((globalThis as { fixture?: unknown }).fixture) resolve()
              else setTimeout(poll, 20)
            }
            poll()
          })
      )
      const call = <T>(name: string, arg?: unknown) =>
        application.evaluate(
          (_, payload: { name: string; arg: unknown }) =>
            (
              globalThis as unknown as {
                fixture: Record<string, (input?: unknown) => Promise<unknown>>
              }
            ).fixture[payload.name](payload.arg),
          { name, arg }
        ) as Promise<T>

      const wide = await call<{ ok: boolean; viewport: { width: number }; hasScreenshot: boolean }>(
        'interactiveDefault',
        900
      )
      assert.equal(wide.ok, true)
      assert.equal(wide.viewport.width, 900)
      assert.equal(wide.hasScreenshot, true)

      const narrow = await call<{
        ok: boolean
        viewport: { width: number }
        hasScreenshot: boolean
      }>('interactiveDefault', 336)
      assert.equal(narrow.ok, true)
      assert.equal(narrow.viewport.width, 336)
      assert.equal(narrow.hasScreenshot, true)

      assert.deepEqual(await call('interactiveExplicitResolved'), { ok: true, hasScreenshot: true })
      assert.deepEqual(await call('displayDefaultResolved'), { ok: true })

      const rootStatic = await call<{ threw: boolean; stage: string; message: string }>(
        'hostRootStatic'
      )
      assert.equal(rootStatic.threw, true)
      assert.equal(rootStatic.stage, 'request')
      assert.match(rootStatic.message, /#root/)

      const rootDynamic = await call<{ threw: boolean; stage: string; message: string }>(
        'hostRootDynamic'
      )
      assert.equal(rootDynamic.threw, true)
      assert.equal(rootDynamic.stage, 'request')
      assert.match(rootDynamic.message, /#root/)

      const script = await call<{ threw: boolean; stage: string; message: string }>('scriptFailure')
      assert.equal(script.threw, true)
      assert.equal(script.stage, 'script')
      assert.match(script.message, /startup exploded/)

      const timeout = await call<{ threw: boolean; stage: string; message: string }>(
        'selectorTimeout'
      )
      assert.equal(timeout.threw, true)
      assert.equal(timeout.stage, 'ready_selector')
      assert.match(timeout.message, /\.never-rendered/)

      const paint = await call<{ threw: boolean; stage: string; message: string }>('paintTimeout')
      assert.equal(paint.threw, true)
      assert.equal(paint.stage, 'paint')
      assert.match(paint.message, /painted screenshot/)
    } finally {
      await application.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)
