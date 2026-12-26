import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'

const REGEX_VALID_URL = /^(?:https?:\/\/)[^\s]+$/i
const DEFAULT_UA = 'Mozilla/5.0 (compatible; baileys-lite link preview)'
const MAX_BYTES = 1024 * 1024

// ─── SSRF guard ──────────────────────────────────────────────────────────────
// Link previews fetch attacker-controlled URLs, so every hop must resolve to a
// public address only. The validated address is pinned into the request lookup
// so a rebinding DNS answer cannot swap in a private IP between check and
// connect (TOCTOU).
const ipv4ToInt = ip => ip.split('.').reduce((acc, part) => ((acc << 8) | Number(part)) >>> 0, 0)
const IPV4_BLOCKED = [
	['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
	['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
	['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
	['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].map(([base, bits]) => [ipv4ToInt(base), bits])

export function isPrivateIpAddress(ip) {
	if (typeof ip !== 'string') return true
	const version = isIP(ip)
	if (version === 4) {
		const value = ipv4ToInt(ip)
		return IPV4_BLOCKED.some(([base, bits]) => (value >>> (32 - bits)) === (base >>> (32 - bits)))
	}
	if (version === 6) {
		const lower = ip.toLowerCase().split('%')[0]
		if (lower === '::' || lower === '::1') return true
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
		if (mapped) return isPrivateIpAddress(mapped[1])
		const first = parseInt(lower.split(':')[0] || '0', 16)
		if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
		if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link local
		if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
		if (lower.startsWith('2001:db8:') || lower === '2001:db8::') return true // documentation
		if (lower.startsWith('64:ff9b:')) return true // NAT64 well-known prefix
		return false
	}
	return true
}

const BLOCKED_HOSTNAMES = /(^|\.)(localhost|local|internal|home|lan|intranet|corp)$/i

export async function resolvePublicHost(hostname) {
	const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase()
	if (!host || BLOCKED_HOSTNAMES.test(host)) throw new Error(`link-preview: blocked host ${host}`)
	if (isIP(host)) {
		if (isPrivateIpAddress(host)) throw new Error(`link-preview: blocked private address ${host}`)
		return [{ address: host, family: isIP(host) }]
	}
	const addresses = await dnsLookup(host, { all: true, verbatim: true })
	if (!addresses.length) throw new Error(`link-preview: could not resolve ${host}`)
	for (const { address } of addresses) {
		if (isPrivateIpAddress(address)) throw new Error(`link-preview: ${host} resolves to a private address`)
	}
	return addresses
}

export async function assertPublicHttpUrl(url) {
	const parsed = new URL(url)
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('link-preview: only http/https URLs are allowed')
	if (parsed.username || parsed.password) throw new Error('link-preview: URLs with credentials are not allowed')
	const addresses = await resolvePublicHost(parsed.hostname)
	return { url: parsed, addresses }
}

// One GET with the validated address pinned; redirects are handled by the
// caller so each hop is revalidated before connecting.
const pinnedGet = (parsed, addresses, headers, timeout) =>
	new Promise((resolve, reject) => {
		const pinned = addresses[0]
		const requestFn = parsed.protocol === 'https:' ? httpsRequest : httpRequest
		const req = requestFn(
			{
				hostname: parsed.hostname,
				port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
				path: parsed.pathname + parsed.search,
				method: 'GET',
				headers,
				servername: parsed.protocol === 'https:' && !isIP(parsed.hostname) ? parsed.hostname : undefined,
				lookup: (_host, opts, cb) => (opts?.all ? cb(null, [{ address: pinned.address, family: pinned.family }]) : cb(null, pinned.address, pinned.family))
			},
			res => resolve(res)
		)
		req.setTimeout(timeout, () => req.destroy(new Error('link-preview: request timed out')))
		req.on('error', reject)
		req.end()
	})

const NAMED = {
	amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
	lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢',
	sect: '§', deg: '°', plusmn: '±', times: '×', divide: '÷', para: '¶', iexcl: '¡', iquest: '¿', shy: '\u00ad', larr: '←', rarr: '→', uarr: '↑',
	darr: '↓', hearts: '♥', check: '✓', star: '☆', infin: '∞', ne: '≠', le: '≤', ge: '≥', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
	micro: 'µ', agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê',
	euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
	ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ', szlig: 'ß', Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä',
	Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ',
	Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý'
}

const LEGACY = /^(amp|lt|gt|quot|nbsp|copy|reg|deg|plusmn|times|divide|para|sect|shy|micro|middot|laquo|raquo|iexcl|iquest|cent|pound|yen)$/

const decodeEntities = (s, inAttr = false) => {
	if (!s.includes('&')) return s
	return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*))(;?)/g, (m, dec, hex, name, semi, offset) => {
		if (name) {
			if (semi && Object.prototype.hasOwnProperty.call(NAMED, name)) return NAMED[name]
			for (let len = name.length; len >= 2; len--) {
				const prefix = name.slice(0, len)
				if (!LEGACY.test(prefix)) continue
				const rest = name.slice(len) + semi
				const next = rest[0] ?? s[offset + m.length]
				if (inAttr && next !== undefined && /[=A-Za-z0-9]/.test(next)) return m
				return NAMED[prefix] + rest
			}
			return m
		}
		const cp = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16)
		if (!cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd'
		return String.fromCodePoint(cp)
	})
}

const TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
const WS = new Set([' ', '\t', '\n', '\f', '\r'])
const isAlpha = c => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))

export function scanHtml(html) {
	const out = { metas: [], links: [], imgs: [], title: undefined, base: undefined }
	const n = html.length
	let i = 0
	while (i < n) {
		const lt = html.indexOf('<', i)
		if (lt === -1) break
		i = lt + 1
		const c = html[i]
		if (c === '!') {

			if (html.startsWith('--', i + 1)) {
				if (html[i + 3] === '>') i += 4
				else if (html.startsWith('->', i + 3)) i += 5
				else {
					const end = html.indexOf('-->', i + 3)
					const alt = html.indexOf('--!>', i + 3)
					const e = end === -1 ? alt : alt === -1 ? end : Math.min(end, alt)
					if (e === -1) break
					i = e + (html.startsWith('--!>', e) ? 4 : 3)
				}
			} else {
				const gt = html.indexOf('>', i)
				if (gt === -1) break
				i = gt + 1
			}
			continue
		}
		if (c === '?') {
			const gt = html.indexOf('>', i)
			if (gt === -1) break
			i = gt + 1
			continue
		}
		if (c === '/') {

			const d = html[i + 1]
			if (d === '>') {
				i += 2
				continue
			}
			const gt = html.indexOf('>', i)
			if (gt === -1) break
			i = gt + 1
			continue
		}
		if (!isAlpha(c)) continue

		let j = i
		while (j < n && !WS.has(html[j]) && html[j] !== '/' && html[j] !== '>') j++
		let name = html.slice(i, j).toLowerCase()
		if (name === 'image') name = 'img'
		const attrs = {}
		let closed = false

		for (;;) {
			while (j < n && (WS.has(html[j]) || html[j] === '/')) j++
			if (j >= n) break
			if (html[j] === '>') {
				j++
				closed = true
				break
			}

			let k = j + 1
			while (k < n && !WS.has(html[k]) && html[k] !== '/' && html[k] !== '>' && html[k] !== '=') k++
			const aname = html.slice(j, k).toLowerCase().replace(/\0/g, '\ufffd')
			j = k
			while (j < n && WS.has(html[j])) j++
			let value = ''
			if (html[j] === '=') {
				j++
				while (j < n && WS.has(html[j])) j++
				const q = html[j]
				if (q === '"' || q === "'") {
					const e = html.indexOf(q, j + 1)
					if (e === -1) {
						j = n
						break
					}
					value = html.slice(j + 1, e)
					j = e + 1
				} else {
					let e = j
					while (e < n && !WS.has(html[e]) && html[e] !== '>') e++
					value = html.slice(j, e)
					j = e
				}
				value = decodeEntities(value, true)
			}
			if (!(aname in attrs)) attrs[aname] = value
		}
		if (!closed) break
		i = j
		if (name === 'meta') out.metas.push(attrs)
		else if (name === 'link') out.links.push(attrs)
		else if (name === 'img') out.imgs.push(attrs)
		else if (name === 'base') {
			if (out.base === undefined && attrs.href) out.base = attrs.href
		}
		if (TEXT_ELEMENTS.has(name)) {

			const re = new RegExp('</' + name + '(?=[\\s/>])', 'i')
			const m = re.exec(html.slice(i))
			const end = m ? i + m.index : n
			if (name === 'title' && out.title === undefined) out.title = decodeEntities(html.slice(i, end))
			i = end
		}
	}
	return out
}

const resolveUrl = (href, base) => {
	try {
		return new URL(href.trim(), base).href
	} catch {
		return undefined
	}
}

const charsetFrom = (contentType, head) => {
	const h = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType || '')
	if (h) return h[1]
	const m = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head) || /<meta[^>]+content\s*=\s*["'][^"']*charset=([\w.:-]+)/i.exec(head)
	return m ? m[1] : 'utf-8'
}

const decodeBody = (bytes, contentType) => {
	const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1')
	const charset = charsetFrom(contentType, head)
	try {
		return new TextDecoder(charset).decode(bytes)
	} catch {
		return new TextDecoder('utf-8').decode(bytes)
	}
}

const readBody = async (res, max) => {
	const chunks = []
	let total = 0
	let tail = ''
	for await (const chunk of res) {
		const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
		chunks.push(value)
		total += value.length
		tail = (tail + value.toString('latin1')).slice(-16)
		if (total >= max || /<\/head\s*>/i.test(tail)) break
	}
	res.destroy()
	return Buffer.concat(chunks).subarray(0, max)
}

export async function getLinkPreview(text, options = {}) {
	if (typeof text !== 'string') throw new Error('link-preview did not receive a valid a url or text')
	const detected = text.replace(/\n/g, ' ').split(' ').find(token => REGEX_VALID_URL.test(token))
	if (!detected) throw new Error('link-preview did not receive a valid a url or text')
	const { timeout = 3000, followRedirects = 'follow', handleRedirects, maxBytes = MAX_BYTES } = options
	const headers = { 'user-agent': DEFAULT_UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9', ...(options.headers || {}) }

	// Redirects are always followed manually so every hop passes the SSRF
	// guard (and the caller's handleRedirects, when given) before connecting.
	let url = detected
	let res
	let currentHeaders = { ...headers }
	for (let hops = 0; ; hops++) {
		const { url: parsed, addresses } = await assertPublicHttpUrl(url)
		res = await pinnedGet(parsed, addresses, currentHeaders, timeout)
		const location = res.headers.location
		if (res.statusCode >= 300 && res.statusCode < 400 && location) {
			const forwarded = new URL(location, url).href
			res.resume()
			res.destroy()
			if (followRedirects === 'error') throw new Error('link-preview: redirect not allowed')
			if (hops >= 10) throw new Error('link-preview: too many redirects')
			if (handleRedirects && !handleRedirects(url, forwarded)) throw new Error('link-preview could not handle redirect')
			if (new URL(forwarded).host !== parsed.host) {
				currentHeaders = { ...currentHeaders }
				for (const name of Object.keys(currentHeaders)) {
					if (/^(authorization|cookie)$/i.test(name)) delete currentHeaders[name]
				}
			}
			url = forwarded
			continue
		}
		break
	}
	const finalUrl = url
	const contentType = (res.headers['content-type'] || '').toLowerCase()
	const type = contentType.split(';')[0].trim()
	const origin = (() => {
		try {
			return new URL(finalUrl).origin
		} catch {
			return ''
		}
	})()
	const defaultFavicons = origin ? [origin + '/favicon.ico'] : []

	if (type.startsWith('image/')) {
		res.destroy()
		return { url: finalUrl, mediaType: 'image', contentType: type, favicons: defaultFavicons }
	}
	if (type.startsWith('audio/') || type.startsWith('video/') || type.startsWith('application/') && !type.includes('html') && !type.includes('xml')) {
		res.destroy()
		return { url: finalUrl, mediaType: type.split('/')[0], contentType: type, favicons: defaultFavicons }
	}
	if (type && !type.includes('html') && !type.includes('xml') && !type.startsWith('text/')) throw new Error(`link-preview: unsupported content type ${type}`)

	const html = decodeBody(await readBody(res, maxBytes), contentType)
	const doc = scanHtml(html)
	const base = doc.base ? (resolveUrl(doc.base, finalUrl) ?? finalUrl) : finalUrl
	const meta = (...keys) => {
		for (const k of keys) {
			const hit = doc.metas.find(a => (a.property ?? a.name ?? '').toLowerCase() === k && a.content !== undefined && a.content.trim() !== '')
			if (hit) return hit.content.trim()
		}
	}
	const metaAll = (...keys) => doc.metas.filter(a => keys.includes((a.property ?? a.name ?? '').toLowerCase()) && a.content?.trim()).map(a => a.content.trim())
	const title = meta('og:title', 'twitter:title') ?? doc.title?.trim() ?? undefined
	const description = meta('og:description', 'twitter:description', 'description')
	const siteName = meta('og:site_name')
	const mediaType = meta('og:type') ?? 'website'

	const images = []
	const pushUrl = (list, href) => {
		if (!href || /^data:/i.test(href.trim())) return
		const u = resolveUrl(href, base)
		if (u && !list.includes(u)) list.push(u)
	}
	for (const v of metaAll('og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src')) pushUrl(images, v)
	if (!images.length) for (const img of doc.imgs.slice(0, 20)) pushUrl(images, img.src)
	const videos = []
	for (const v of metaAll('og:video', 'og:video:url', 'og:video:secure_url')) pushUrl(videos, v)
	const favicons = []
	for (const l of doc.links) if (/(^|\s)(shortcut\s+)?icon(\s|$)|apple-touch-icon/i.test(l.rel ?? '') && l.href) pushUrl(favicons, l.href)
	if (!favicons.length) favicons.push(...defaultFavicons)

	return { url: finalUrl, title, siteName, description, mediaType, contentType: type || 'text/html', images, videos, favicons }
}
