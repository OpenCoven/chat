import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

// No host VNC or websockify port. docker exec is the container's only
// connection. Require a per-run random path before spawning a subprocess.
export async function desktop(dir, name, cleanup, lab = false) {
  const context =
    process.env.DOCKER_CONTEXT ||
    execFileSync('docker', ['context', 'show'], { encoding: 'utf8' }).trim();
  const prefix = ['--context', context];
  const address = execFileSync(
    'docker',
    [...prefix, 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { encoding: 'utf8' },
  );
  if (process.env.DOCKER_HOST || !address.startsWith('unix:///'))
    throw Error('Local Docker socket required');
  const docker = (...args) =>
    execFileSync('docker', [...prefix, ...args], { stdio: 'ignore', timeout: 480000 });
  const tag = `${name}:offline`;
  docker('build', '--tag', tag, 'scripts/cloud-qualification/desktop');
  cleanup.push(() => docker('image', 'rm', tag));
  // Separate process, network and mount namespaces. Only the X11 socket
  // directory is shared. The desktop user cannot own the relay listeners.
  const isolation = [
    '--detach',
    '--init',
    '--network',
    'none',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=96m',
    '--memory=384m',
    '--pids-limit',
    '96',
  ];
  const session = `${name}-session`;
  // Create the service first. The image supplies the X socket directory
  // permissions when Docker initializes the new volume.
  docker('run', '--name', name, ...isolation, '--mount', 'type=volume,dst=/tmp/.X11-unix', tag);
  cleanup.push(() => docker('rm', '-fv', name));
  const volume = execFileSync(
    'docker',
    [
      ...prefix,
      'inspect',
      '--type=container',
      '--format',
      '{{range .Mounts}}{{if eq .Destination "/tmp/.X11-unix"}}{{.Name}}{{end}}{{end}}',
      name,
    ],
    { encoding: 'utf8' },
  ).trim();
  if (!/^[a-f0-9]{64}$/.test(volume)) throw Error('Missing disposable display volume');
  docker(
    'run',
    '--name',
    session,
    ...isolation,
    '--mount',
    `type=volume,src=${volume},dst=/tmp/.X11-unix,readonly`,
    '--user',
    'visitor',
    '--env',
    lab ? 'DESKTOP=Lab' : 'DESKTOP=Studio',
    '--entrypoint',
    'sh',
    tag,
    '/opt/session.sh',
  );
  cleanup.push(() => docker('rm', '-f', session));
  docker('exec', name, 'python3', '/opt/ready.py');
  docker('exec', session, 'xdpyinfo');
  const path = `/${randomBytes(32).toString('hex')}`;
  const sockets = new Set();
  const children = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(3000, () => socket.destroy());
    let buffer = Buffer.alloc(0);
    socket.on('data', function header(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 16384) return socket.destroy();
      if (buffer.indexOf('\r\n\r\n') === -1) return;
      const request = buffer.toString('latin1');
      const control = request.startsWith(`GET ${path}/control HTTP/1.1\r\n`);
      if (!control && !request.startsWith(`GET ${path} HTTP/1.1\r\n`)) return socket.destroy();
      socket.off('data', header);
      socket.setTimeout(0);
      const pipe = spawn(
        'docker',
        [
          ...prefix,
          'exec',
          '-i',
          name,
          'socat',
          'STDIO',
          control ? 'TCP:127.0.0.1:6080' : 'TCP:127.0.0.1:6081',
        ],
        { stdio: ['pipe', 'pipe', 'ignore'] },
      );
      children.add(pipe);
      pipe.once('close', () => children.delete(pipe));
      socket.on('close', () => pipe.kill());
      for (const stream of [pipe, pipe.stdin, pipe.stdout])
        stream.on('error', () => socket.destroy());
      pipe.on('exit', () => socket.destroy());
      pipe.stdin.write(buffer);
      socket.pipe(pipe.stdin);
      pipe.stdout.pipe(socket);
    });
  });
  server.maxConnections = 8;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  writeFileSync(
    join(dir, lab ? 'lab.json' : 'desktop.json'),
    JSON.stringify({ port: server.address().port, path }),
    {
      mode: 0o600,
    },
  );
  return Object.assign(() => Math.max(sockets.size, children.size), {
    checkInput(mode) {
      if (mode !== 'held' && mode !== 'clean') throw Error('Invalid input observation');
      docker('exec', name, 'python3', '/opt/release.py', mode);
    },
  });
}
