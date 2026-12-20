<div align="center">

# 🔮 @pandora/baileys

**Biblioteca WhatsApp Web completa, limpa e sem dependências — feita para bots.**

[![versão](https://img.shields.io/badge/vers%C3%A3o-1.0.0-8b5cf6?style=flat-square)](https://github.com/nachtzinho/pandora-baileys)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![dependências](https://img.shields.io/badge/depend%C3%AAncias-0-brightgreen?style=flat-square)](#por-que-a-pandorabaileys)
[![licença](https://img.shields.io/badge/licen%C3%A7a-MIT-blue?style=flat-square)](LICENSE)
[![auto-follow](https://img.shields.io/badge/auto--follow-removido-red?style=flat-square)](#seguran%C3%A7a-e-limpeza)

[Instalação](#instala%C3%A7%C3%A3o) •
[Início rápido](#in%C3%ADcio-r%C3%A1pido) •
[Enviar mensagens](#enviar-mensagens) •
[Eventos](#eventos) •
[Grupos e canais](#grupos-comunidades-e-canais) •
[Segurança](#seguran%C3%A7a-e-limpeza)

</div>

---

## O que é

A **@pandora/baileys** é uma biblioteca para conectar no WhatsApp Web (multi-device) direto do Node.js, no estilo da [Baileys](https://github.com/WhiskeySockets/Baileys): você cria um socket, pareia com QR code ou código de pareamento, escuta eventos e envia mensagens — sem navegador, sem Puppeteer e **sem nenhuma dependência externa**.

Ela nasceu da junção auditada de duas forks — [`@dnuzi/baileys@0.2.3`](https://www.npmjs.com/package/@dnuzi/baileys) (base, zero dependências) e [`@zervonexx/baileys@6.0.2`](https://www.npmjs.com/package/@zervonexx/baileys) (referência auditada) — com tudo que era abuso de sessão **editado fora**: nada de seguir canal do autor sozinho, banner no import, trava de crédito ou upload da sua mídia para servidor de terceiro. Veja [Segurança e limpeza](#seguran%C3%A7a-e-limpeza).

> ⚠️ **Projeto não oficial.** Não é afiliado ao WhatsApp nem à Meta. Use por sua conta e risco, de preferência testando primeiro num número secundário. Automação pode violar os Termos de Serviço do WhatsApp e resultar em banimento do número.

## Por que a @pandora/baileys?

- 📦 **Zero dependências** — `npm install` não baixa árvore de pacotes; funciona bem até no Termux/Android.
- 🧹 **Limpa de verdade** — auto-follow, auto-react, banner, doação embutida, install scripts e anti-tamper de crédito removidos e provados por grep.
- 🔘 **Botões e listas nativos** — quick reply, URL, ligação, copiar código (Pix!), lista single-select, carrossel, álbum, enquete e builders fluentes.
- 🔊 **Figurinha com áudio em uma mensagem só** — sound sticker nativo, a partir de imagem, vídeo ou figurinha + áudio.
- 👥 **Grupos, comunidades e canais completos** — criar, administrar, convites, aprovações, newsletter com dezenas de métodos.
- 💾 **Auth do seu jeito** — multi-file, single-file, SQLite, MongoDB ou Keyv.
- ⚡ **456 exports** — proto completo, builders, utilidades de mídia, view-once, status, VoIP e mais.
- 🔕 **Sem chamada externa automática** — `fetchLiveWaWebVersion: false` por padrão; a lib só fala com o WhatsApp.

## Recursos

| Área | O que tem |
|---|---|
| Conexão | QR code no terminal, código de pareamento, reconexão por motivo (`DisconnectReason`), presença online/offline |
| Mensagens | Texto, imagem, vídeo, áudio/PTT, documento, figurinha, localização, contato, reação, enquete, edição, apagar, encaminhar, citar |
| Interativos | Botões native-flow (reply/URL/call/copy/flow…), lista single-select, carrossel, álbum, produto/pedido/pagamento, evento, AI-rich |
| Figurinhas | Figurinha com áudio (1 mensagem), sticker react, pack de figurinhas, EXIF pack/autor |
| Grupos | Criar, metadata, participantes (add/remover/promover), convite, configurações, descrição, efêmero, pedidos de entrada |
| Comunidades | Criar, vincular grupos, participantes, convites, configurações |
| Canais (newsletter) | Criar, seguir **só manualmente**, metadata, reagir, buscar mensagens, insights, inscritos, diretório |
| Status | Postar, mencionar, reagir, marcar visto, audiência |
| Privacidade/perfil | Foto, nome, recado, bloqueio, configurações de privacidade, etiquetas (labels) |
| Utilidades | Download de mídia, thumbnail, waveform de áudio, view-once, LID ↔ número, USync, proto `WAProto` completo |

## Instalação

Requer **Node.js ≥ 18**. A instalação é pelo GitHub:

```bash
npm install github:nachtzinho/pandora-baileys
```

> O escopo `@pandora` no npm exige uma organização no npm; enquanto ela não existe, a instalação oficial é pelo GitHub, como acima. O nome do pacote continua `@pandora/baileys`, então o import não muda.

O pacote é **ESM** (`"type": "module"`). Use `import`, não `require`:

```js
import makeWASocket from '@pandora/baileys'
```

## Início rápido

### Conectar com QR code

```js
import makeWASocket, { useMultiFileAuthState, DisconnectReason } from '@pandora/baileys'

async function conectar() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_pandora')

    const sock = makeWASocket({
        auth: state,
        printQRInTerminal: true, // mostra o QR no terminal
    })

    sock.ev.on('creds.update', saveCreds) // salva a sessão a cada mudança

    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
        if (connection === 'open') {
            console.log('🔮 Pandora conectada!')
        }
        if (connection === 'close') {
            const codigo = lastDisconnect?.error?.output?.statusCode
            const deslogado = codigo === DisconnectReason.loggedOut
            console.log('Conexão fechada:', codigo, deslogado ? '(deslogado)' : '(reconectando…)')
            if (!deslogado) conectar() // reconecta, exceto se foi logout
        }
    })

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return
        const msg = messages[0]
        if (!msg.message || msg.key.fromMe) return

        const texto = msg.message.conversation
            || msg.message.extendedTextMessage?.text
            || ''

        if (texto === '!ping') {
            await sock.sendMessage(msg.key.remoteJid, { text: '🏓 Pong!' }, { quoted: msg })
        }
    })

    return sock
}

conectar()
```

Na primeira vez, escaneie o QR em **WhatsApp → Aparelhos conectados → Conectar um aparelho**. A sessão fica salva na pasta `auth_pandora` — **nunca compartilhe essa pasta**, ela é a sua conta logada.

### Conectar com código de pareamento

Sem QR: peça um código de 8 caracteres e digite no celular em **Aparelhos conectados → Conectar com número de telefone**.

```js
import makeWASocket, { useMultiFileAuthState } from '@pandora/baileys'

const { state, saveCreds } = await useMultiFileAuthState('auth_pandora')
const sock = makeWASocket({ auth: state })

sock.ev.on('creds.update', saveCreds)

if (!sock.authState.creds.registered) {
    const numero = '5511999999999' // DDI + DDD + número, só dígitos
    const codigo = await sock.requestPairingCode(numero)
    console.log('Código de pareamento:', codigo)
}
```

> O número é o **do bot** (o que vai ficar conectado), com código do país e sem `+`, espaços ou traços.

## Enviar mensagens

Tudo passa por `sock.sendMessage(jid, conteudo, opcoes)`. O `jid` é o endereço da conversa: `5511999999999@s.whatsapp.net` (privado), `120363000000000000@g.us` (grupo) ou `status@broadcast` (status).

### Texto e mídia

```js
// Texto (com menções)
await sock.sendMessage(jid, { text: 'Olá, @5511999999999!', mentions: ['5511999999999@s.whatsapp.net'] })

// Imagem, vídeo, documento (Buffer, caminho ou { url })
await sock.sendMessage(jid, { image: { url: 'https://exemplo.com/foto.jpg' }, caption: 'Legenda' })
await sock.sendMessage(jid, { video: fs.readFileSync('video.mp4'), caption: 'Vídeo' })
await sock.sendMessage(jid, { document: { url: 'https://exemplo.com/doc.pdf' }, mimetype: 'application/pdf', fileName: 'doc.pdf' })

// Áudio comum e áudio de voz (PTT)
await sock.sendMessage(jid, { audio: { url: 'https://exemplo.com/musica.mp3' }, mimetype: 'audio/mpeg' })
await sock.sendMessage(jid, { audio: fs.readFileSync('voz.ogg'), mimetype: 'audio/ogg; codecs=opus', ptt: true })

// Figurinha, localização, contato e reação
await sock.sendMessage(jid, { sticker: fs.readFileSync('figu.webp') })
await sock.sendMessage(jid, { location: { degreesLatitude: -22.9068, degreesLongitude: -43.1729, name: 'Rio de Janeiro' } })
await sock.sendMessage(jid, { react: { text: '💜', key: msg.key } })

// Enquete
await sock.sendMessage(jid, { poll: { name: 'Qual o melhor?', values: ['Pandora', 'Outros'], selectableOptionsCount: 1 } })
```

Atalhos equivalentes também existem: `sock.sendText(jid, texto)`, `sendImage`, `sendVideo`, `sendAudio`, `sendDocument`, `sendSticker`, `sendLocation`, `sendReaction` e `sendPoll(jid, nome, opcoes)`.

### Botões

Com o builder `Button` (native-flow, o formato atual do WhatsApp):

```js
import { Button } from '@pandora/baileys'

await new Button(sock)
    .setTitle('🔮 Pandora')
    .setBody('Escolha uma opção:')
    .setFooter('pandora-baileys')
    .reply('📋 Menu', 'menu')
    .url('🌐 Site', 'https://github.com/nachtzinho/pandora-baileys')
    .copy('📋 Copiar Pix', 'chave-pix-aqui')
    .call('📞 Ligar', '+5511999999999')
    .send(jid)
```

Outros tipos de botão do builder: `select` (lista), `catalog`, `flow`, `openWebview`, `remind`, `address`, `sendLocation`, `reviewAndPay`, `orderDetails`… E dá para mandar direto pelo `sendMessage` com `interactiveButtons`/`nativeFlow`, `templateButtons` ou `buttons` (legado).

> Nem todo cliente renderiza botão (WhatsApp modificado, por exemplo, pode não mostrar). Para bot público, ofereça sempre um caminho por texto também.

### Lista (single-select)

```js
await sock.sendMessage(jid, {
    text: 'Escolha uma categoria:',
    footer: '🔮 Pandora',
    title: 'Menu',
    buttonText: '📋 Abrir menu',
    sections: [
        {
            title: 'Categorias',
            rows: [
                { title: '🎵 Downloads', rowId: 'downloads', description: 'Play, vídeo, áudio' },
                { title: '🖼️ Figurinhas', rowId: 'figurinhas', description: 'Sticker, attp, ttp' },
                { title: '👥 Grupos', rowId: 'grupos', description: 'Admin e proteções' },
            ],
        },
    ],
})
```

### Figurinha com áudio (uma mensagem só)

O sound sticker nativo: figurinha e som **na mesma mensagem**, não dois envios separados. Requer `ffmpeg` no sistema para converter.

```js
// Vídeo curto vira figurinha animada com o som dele
await sock.sendMessage(jid, {
    stickerAudio: { video: fs.readFileSync('video.mp4'), packname: 'Pandora', author: 'nacht' },
})

// Imagem/figurinha + áudio separado
await sock.sendMessage(jid, {
    stickerAudio: { image: fs.readFileSync('foto.png'), audio: fs.readFileSync('som.mp3') },
})
```

Também dá para chamar a função direto: `import { sendStickerAudio } from '@pandora/baileys'` e `sendStickerAudio(sock, jid, { video, packname, author })`.

### Baixar mídia recebida

```js
import { downloadMediaMessage } from '@pandora/baileys'

const buffer = await downloadMediaMessage(msg, 'buffer', {})
fs.writeFileSync('baixado.jpg', buffer)
```

## Eventos

Tudo chega por `sock.ev.on(evento, handler)`:

| Evento | Quando dispara |
|---|---|
| `connection.update` | QR novo, conectando, aberto, fechado (com motivo) |
| `creds.update` | Credenciais mudaram — ligue no `saveCreds` |
| `messages.upsert` | Mensagens novas (`type: 'notify'` = ao vivo, `'append'` = histórico) |
| `messages.update` | Edição, status de entrega/leitura, etc. |
| `messages.delete` | Mensagem apagada |
| `messages.reaction` | Reação adicionada/removida |
| `message-receipt.update` | Recibos (tick azul) |
| `presence.update` | Online/digitando/gravando de alguém |
| `chats.upsert` / `chats.update` / `chats.delete` | Conversas criadas/alteradas/apagadas |
| `contacts.upsert` / `contacts.update` | Contatos |
| `groups.upsert` / `groups.update` | Grupos |
| `group-participants.update` | Entrou/saiu/promoveu/rebaixou no grupo |
| `group.join-request` | Pedido para entrar no grupo |
| `call` | Chamada recebida |
| `messaging-history.set` | Sincronização de histórico |
| `lid-mapping.update` | Mapeamento LID ↔ número de telefone |
| `newsletter.reaction` / `newsletter.view` | Reações/visualizações em canal |
| `blocklist.update` | Lista de bloqueados mudou |

```js
sock.ev.on('group-participants.update', ({ id, participants, action }) => {
    console.log(action, participants, 'em', id) // action: add | remove | promote | demote
})

sock.ev.on('call', async (chamadas) => {
    for (const chamada of chamadas) {
        if (chamada.status === 'offer') await sock.rejectCall(chamada.id, chamada.from)
    }
})
```

## Grupos, comunidades e canais

```js
// Grupos
const grupo = await sock.groupCreate('Meu grupo', ['5511999999999@s.whatsapp.net'])
const meta = await sock.groupMetadata(grupo.id)
await sock.groupParticipantsUpdate(grupo.id, ['5511888888888@s.whatsapp.net'], 'add') // add | remove | promote | demote
await sock.groupUpdateSubject(grupo.id, 'Novo nome')
await sock.groupUpdateDescription(grupo.id, 'Nova descrição')
const convite = await sock.groupInviteCode(grupo.id)
await sock.groupAcceptInvite(convite)
await sock.groupSettingUpdate(grupo.id, 'announcement') // só admins falam
await sock.groupLeave(grupo.id)

// Comunidades
const comunidade = await sock.communityCreate('Minha comunidade', 'Descrição')
await sock.communityLinkGroup(grupo.id, comunidade.id)

// Canais (newsletter) — seguir é SEMPRE manual, chamado por você
const canal = await sock.newsletterCreate('Meu canal', 'Descrição do canal')
await sock.newsletterFollow('120363000000000000@newsletter')
const info = await sock.newsletterMetadata('jid', '120363000000000000@newsletter')
await sock.newsletterUnfollow('120363000000000000@newsletter')
```

## Presença, leitura e perfil

```js
await sock.sendPresenceUpdate('composing', jid)  // digitando… (available | unavailable | composing | recording | paused)
await sock.readMessages([msg.key])               // marca como lida (tick azul)
const foto = await sock.profilePictureUrl(jid, 'image')
const [resultado] = await sock.onWhatsApp('5511999999999') // { exists, jid }
await sock.updateProfileName('Pandora')
await sock.updateBlockStatus(jid, 'block')       // block | unblock
```

## Autenticação e armazenamento

| Função | Onde guarda a sessão |
|---|---|
| `useMultiFileAuthState(pasta)` | Uma pasta com vários JSON (recomendado para bot) |
| `useSingleFileAuthState(arquivo)` | Um único arquivo JSON |
| `useSqliteAuthState(opcoes)` | SQLite |
| `useMongoDBAuthState(opcoes)` | MongoDB |
| `useKeyvAuthState(opcoes)` | Qualquer store Keyv |

Todas retornam `{ state, saveCreds }`. Passe `state` em `auth` e ligue `sock.ev.on('creds.update', saveCreds)`. Para guardar mensagens e responder retry corretamente, forneça também um `getMessage` na config e um store próprio (a lib não impõe banco nenhum).

## Configuração

`makeWASocket(config)` aceita, entre outras:

| Opção | Padrão | Para quê |
|---|---|---|
| `auth` | — | Estado de autenticação (obrigatório na prática) |
| `printQRInTerminal` | `false` | Imprime o QR no terminal |
| `browser` | `Browsers.macOS('Chrome')` | Identidade do aparelho conectado |
| `markOnlineOnConnect` | `true` | Ficar online ao conectar |
| `syncFullHistory` | `true` | Sincronizar histórico completo |
| `fetchLiveWaWebVersion` | `false` | Buscar versão do WA Web ao vivo (chamada externa) |
| `performanceMode` | `'balanced'` | `'high'`, `'low-memory'` ou `'nano'` para muitas sessões |
| `autoStatus` | `false` | Ver/reagir status automaticamente (opt-in, desligado) |
| `getMessage` | — | Buscar mensagem por chave (retry de mídia) |
| `cachedGroupMetadata` | — | Cache de metadata de grupo seu |
| `logger` | interno | Logger compatível com pino |
| `version` | embutida | Versão do WA Web anunciada |

## Reconexão

A lib **não** reconecta sozinha: quem decide é o seu código, olhando o motivo do fechamento. Regra prática:

- `DisconnectReason.loggedOut` (401) — sessão morreu; apague a pasta de auth e pareie de novo. **Não** reconecte em loop.
- `connectionReplaced` (440) — outra sessão assumiu; pare.
- `restartRequired` (515) — normal logo após parear; reconecte na hora.
- `connectionClosed` (428), `connectionLost`/`timedOut` (408), `unavailableService` (503) — queda de rede; reconecte com espera crescente (backoff).
- `forbidden` (403) — espere bastante antes de tentar de novo.

O exemplo do [Início rápido](#in%C3%ADcio-r%C3%A1pido) já faz o básico disso.

## Segurança e limpeza

Forks de Baileys viraram vetor de abuso: várias seguem os canais do autor usando a sessão de quem instala, reagem em postagens, injetam link de doação nas mensagens ou sobem sua mídia para servidor de terceiro. As duas bases desta lib foram auditadas estaticamente, arquivo por arquivo, e o resultado foi:

**Na `@zervonexx/baileys@6.0.2`:** auto-follow confirmado — JIDs de 2 canais do autor hardcoded, ligado por padrão, seguindo ao conectar e repetindo a cada 30s (ainda desmutando notificações), banner no import, upload de mídia para Catbox/Pomf e reações em massa fake. **Nada disso foi incorporado**: código, JIDs e comportamento apagados. `newsletterFollow` existe só como API manual, chamada por você.

**Na `@dnuzi/baileys@0.2.3`:** limpa de follow/react/doação, mas com anti-tamper de crédito ofuscado que bloqueava o socket se o crédito fosse removido ou o pacote renomeado, banner incondicional, marcadores do autor e script de `preinstall`. **Tudo removido.**

**Na @pandora/baileys:** grep final de auto-follow, JIDs de autor, anti-tamper, doação, install scripts e `eval`/`new Function` = **zero**. Sem banner, sem phone-home, sem upload a terceiros, sem reação automática. Os extras da zervonexx que exigiam 41 dependências e upload externo não foram portados — estão documentados aqui em vez de fingidos.

Mesmo assim: teste primeiro num **número secundário**, confira os **canais seguidos** depois de parear e nunca compartilhe a pasta de autenticação.

## Estrutura do pacote

```
src/
  index.js            → makeWASocket + 456 exports
  defaults.js         → configuração padrão
  socket/             → conexão, envio, chats, grupos/canais, comunidades
  foundation/         → builders, AI-rich, command engine, logger, performance
  utils/              → auth, mídia, figurinha com áudio, view-once, status…
  voip/               → chamadas (export @pandora/baileys/voip)
WAProto/              → protocolo do WhatsApp (protobuf)
```

## Origens e licença

Licença **MIT** — veja [LICENSE](LICENSE) e [NOTICE.md](NOTICE.md).

- Base: [`@dnuzi/baileys@0.2.3`](https://www.npmjs.com/package/@dnuzi/baileys) (MIT, © DanuZz), limpa como descrito acima.
- Referência auditada: [`@zervonexx/baileys@6.0.2`](https://www.npmjs.com/package/@zervonexx/baileys) (MIT, © zervonex) — partes abusivas não incorporadas.
- Baileys original: [WhiskeySockets/adiwajshing](https://github.com/WhiskeySockets/Baileys) (MIT).

Feita para a **Pandora**, o bot do nacht. 🔮
