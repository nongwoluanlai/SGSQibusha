// Rhino (AutoJS6) fast & safe JS obfuscator for engine/*.js
// Rhino is an interpreted JVM JS engine (no V8 JIT), so we avoid RC4 & controlFlowFlattening
// and use hexadecimal identifier mangling + rotated/shuffled base64 string arrays (+ splitStrings/numbersToExpressions on pak.js).
const fs = require('fs');
const path = require('path');
const JavaScriptObfuscator = require('./obf_deps/node_modules/javascript-obfuscator');

const engineDir = process.argv[2];
if (!engineDir || !fs.existsSync(engineDir)) {
    console.error('Usage: node obfuscate_engine.js <release_engine_dir>');
    process.exit(1);
}

const HOT_FILES = new Set(['frame.js', 'locator.js', 'hand.js', 'geometry.js']);

const files = fs.readdirSync(engineDir).filter(f => f.endsWith('.js')).sort();
for (const file of files) {
    const full = path.join(engineDir, file);
    const src = fs.readFileSync(full, 'utf8');
    const isHot = HOT_FILES.has(file);
    const isPak = (file === 'pak.js');

    const opts = {
        target: 'node',
        compact: true,
        simplify: true,
        identifierNamesGenerator: 'hexadecimal',
        renameGlobals: false,
        renameProperties: false,
        selfDefending: false,
        disableConsoleOutput: false,
        debugProtection: false,
        stringArray: true,
        stringArrayRotate: true,
        stringArrayShuffle: true,
        stringArrayIndexShift: true,
        stringArrayEncoding: ['base64'],
        stringArrayThreshold: isPak ? 1.0 : (isHot ? 0.5 : 0.8),
        splitStrings: isPak,
        splitStringsChunkLength: 6,
        numbersToExpressions: isPak,
        controlFlowFlattening: false,
        deadCodeInjection: false,
        transformObjectKeys: false,
        unicodeEscapeSequence: false,
        reservedNames: ['^module$', '^exports$', '^require$', '^DataStore$', '^Screen$', '^Frame$', '^PakReader$']
    };

    const res = JavaScriptObfuscator.obfuscate(src, opts);
    const out = res.getObfuscatedCode();
    fs.writeFileSync(full, out, 'utf8');
    console.log(`[obf] ${file}: ${src.length} -> ${out.length} bytes (${isPak ? 'pak-strong' : (isHot ? 'fast' : 'std')})`);
}
