# @pandora/baileys

Biblioteca WhatsApp Web (Baileys) da Pandora: junção limpa de `@dnuzi/baileys@0.2.3` (base zero-dependências) com a auditoria/limpeza do `@zervonexx/baileys@6.0.2`.

## Instalação (GitHub)

```bash
npm install github:nachtzinho/pandora-baileys
```

> O escopo npm `@pandora` exige uma organização no npm; por enquanto a instalação é pelo GitHub.

## Uso

```js
import makeWASocket from '@pandora/baileys'
const sock = makeWASocket({ /* auth, logger, ... */ })
```

## Limpeza aplicada

- **Auto-follow removido**: a base zervonexx seguia 2 canais do autor por padrão a cada 30s — código e JIDs apagados; `newsletterFollow` existe só como API manual chamada por você.
- Sem banner no import, sem anti-tamper de crédito, sem install scripts, sem doação embutida, sem upload de mídia para terceiros, sem reação automática.
- `fetchLiveWaWebVersion: false` por padrão (zero chamada externa automática).
- Extras da zervonexx que exigiam 41 dependências/upload externo não foram portados; a base já traz builders, AI-rich, figurinha com áudio e VoIP sem dependências.

## Origens e licença

MIT. Veja `LICENSE` e `NOTICE.md`. Teste primeiro num número secundário e confira os canais seguidos após parear.
