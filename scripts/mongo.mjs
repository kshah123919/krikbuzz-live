export function localMongo(docker) {
  const names = docker('ps', '-a', '--format', '{{.Names}}').split('\n')
  let name = 'krikbuzz-mongo'
  if (!names.includes(name) && names.includes('krik-phase1')) {
    name = 'krik-phase1'
    console.log('Reusing legacy krik-phase1 to keep existing data.')
  }
  if (!names.includes(name)) {
    docker('run', '-d', '--name', name, '-p', '127.0.0.1:27017:27017',
      '-v', 'krikbuzz-mongo-data:/data/db', 'mongo:8')
  } else if (docker('inspect', '-f', '{{.State.Running}}', name) !== 'true') {
    docker('start', name)
  }
  const mapping = docker('port', name, '27017/tcp').match(/^(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)$/m)
  if (!mapping) throw new Error('MongoDB needs a published local port. Existing data was left intact.')
  return 'mongodb://127.0.0.1:' + mapping[1] + '/krikbuzz'
}
