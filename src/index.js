import { DEFAULT_CONNECTION_CONFIG } from './defaults.js'
import { makeMessageBuilderSocket } from './socket/socket-builder.js'
import { applyPerformanceMode } from './foundation/performance.js'

const makeWASocket = config => {
	const newConfig = {
		...DEFAULT_CONNECTION_CONFIG,
		...config,
		_hasExplicitVersion: config?.version !== undefined,
		logger: config?.logger ?? DEFAULT_CONNECTION_CONFIG.logger
	}
	applyPerformanceMode(newConfig, config)
	return makeMessageBuilderSocket(newConfig)
}

makeWASocket.default = makeWASocket

export * from '../WAProto/index.js'
export * from './constants.js'
export * from './defaults.js'
export * from './binary/wa-binary.js'
export * from './wam/wam.js'
export * from './wam/wam-constants.js'
export * from './socket/usync.js'
export * from './socket/socket-builder.js'
export { CHAT_THEMES } from './socket/messages-send.js'
export * from './foundation/ai-rich.js'
export * from './foundation/builders.js'
export * from './foundation/command-engine.js'
export * from './foundation/qrcode-terminal.js'
export * from './foundation/performance.js'
export * from './utils/wa-protocol-core.js'
export * from './utils/auth-state-core.js'
export * from './utils/auth-state-storage.js'
export * from './utils/use-keyv-auth-state.js'
export * from './utils/modern-messages.js'
export * from './utils/cstoken.js'
export * from './utils/spam-report-utils.js'
export * from './utils/media.js'
export { getLinkPreview, isPrivateIpAddress, assertPublicHttpUrl, resolvePublicHost } from './foundation/link-preview.js'
export * from './utils/sticker-audio.js'
export * from './utils/sticker-react.js'
export * from './utils/view-once.js'
export * from './utils/status.js'
export * from './utils/message-compose.js'
export * from './utils/chat-sync.js'
export * from './utils/message-processing.js'

export { makeWASocket }
export default makeWASocket
export * from './utils/scheduled-messages.js'
