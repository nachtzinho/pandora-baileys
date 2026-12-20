const _META_SYM = Symbol.for('wa.runtime.meta')

/**
 * Preserves property descriptors (including live getters like `sock.user` and `sock.connectionHealth`)
 * when extending a socket object across wrapper layers.
 */
export function extendSocket(sock, ...extensions) {
	const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(sock))
	for (const ext of extensions) {
		if (ext && typeof ext === 'object') {
			Object.defineProperties(out, Object.getOwnPropertyDescriptors(ext))
		}
	}
	if (!Object.prototype.hasOwnProperty.call(out, _META_SYM)) {
		Object.defineProperty(out, _META_SYM, {
			value: Object.freeze({ o: '@pandora/baileys' }),
			enumerable: false,
			writable: false,
			configurable: false
		})
	}
	return out
}
