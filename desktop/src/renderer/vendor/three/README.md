three.js r186 (MIT, see LICENSE), copied from node_modules so the app needs no bundler:

    cp node_modules/three/build/three.module.js node_modules/three/build/three.core.js src/renderer/vendor/three/
    sed "s#from 'three'#from './three.module.js'#" node_modules/three/examples/jsm/environments/RoomEnvironment.js > src/renderer/vendor/three/RoomEnvironment.js

Used by cassette3d.js only.
