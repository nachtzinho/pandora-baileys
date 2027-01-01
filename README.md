<div align="center">

<img src="assets/nazuna-topo.svg" alt="Nazuna" width="640">

# 🔮 @pandora/baileys

**Biblioteca completa para conectar no WhatsApp pelo Node.js, feita para bots.**

Sem navegador, sem Puppeteer e sem dependências externas.

[![versão](https://img.shields.io/badge/vers%C3%A3o-1.4.0-8b5cf6?style=flat-square)](https://github.com/nachtzinho/pandora-baileys)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![dependências](https://img.shields.io/badge/depend%C3%AAncias-0-brightgreen?style=flat-square)](#o-que-tem-dentro)
[![licença](https://img.shields.io/badge/licen%C3%A7a-MIT-blue?style=flat-square)](LICENSE)

[Instalação](#instalação) •
[Exemplo completo](#exemplo-completo-um-bot-funcionando) •
[Mensagens](#enviar-mensagens) •
[Eventos](#eventos) •
[Grupos e canais](#grupos-comunidades-e-canais) •
[Status](#status) •
[Chamadas](#chamadas-voip) •
[Configuração](#configuração)

</div>

---

## O que é

A **@pandora/baileys** conecta um número de WhatsApp como aparelho vinculado, direto do Node.js. Você cria um socket, pareia com QR code ou código de pareamento, escuta eventos (mensagem chegou, entrou no grupo, chamada recebida…) e envia de volta texto, mídia, botões, listas, enquetes, figurinhas, status e até chamadas de voz com música.

Ela foi pensada para quem faz bot:

- 📦 **Zero dependências** — o `npm install` não baixa árvore de pacotes. Roda bem em servidor, PC e até no Termux/Android.
- 🔘 **Botões e listas nativos** — resposta rápida, abrir link, ligar, copiar código (Pix), lista de opções, carrossel, álbum e enquete, com builders fluentes.
- 🔊 **Figurinha com áudio em uma mensagem só** — o som vai dentro da figurinha, não como um segundo envio.
- 📞 **Chamadas de verdade** — ligar para uma pessoa, abrir chamada de grupo, tocar música na call, aceitar, recusar e gravar.
- 👥 **Grupos, comunidades e canais** — criar, administrar, convidar, aprovar entrada, seguir canal manualmente, reagir em postagem.
- 🟢 **Status completo** — postar texto/foto/vídeo/áudio, status de grupo, apagar, reagir e marcar como visto.
- 💾 **Sessão do seu jeito** — pasta de arquivos, arquivo único, SQLite, MongoDB ou Keyv.
- ⚡ **460 exports** — protocolo completo (`WAProto`), builders, utilidades de mídia, LID ↔ número, view-once e muito mais.
- 🛡️ **Endurecida contra abuso** — download de mídia só de host `*.whatsapp.net` via https com MAC conferido e redirect limitado, link preview com bloqueio SSRF (IP privado/loopback, revalidado a cada redirect), reenvio por retry só para quem era destinatário, teto ao descompactar histórico/nós binários, segredos redigidos dos logs e ffmpeg restrito a arquivo/pipe local.
- 🎁 **Novidades 1.4.0** — Live Photo (foto em movimento), `mentionAdmins: true`, figurinha avatar (`isAvatar: true`), controles de mídia na call (seek, posição, qualidade e bitrate do vídeo, reconectar mídia), watchdog de conexão zumbi com evento `connection.watchdog`, anti-405 com dica de backoff longo e evento `messages.decrypt-failed` sem expor conteúdo.
- 🎁 **Novidades 1.3.0** — pedir localização (`requestLocation`), oferta híbrida com countdown + copiar código, votar em enquete e responder evento em chat comum, manter mensagem no chat (keep), pack de figurinhas real até 60, detectar grupo suspenso, atribuir chat a agente, fixar chat, produtos sem timeout, álbum em grupo, placeholder de chat restrito, pairing retomável com nome customizado, upload HD dual, enquete em canal e download progressivo de vídeo.
- 🔕 **Nada automático escondido** — sem banner, sem seguir canal sozinha, sem reagir sozinha, sem enviar sua mídia para servidor de terceiro e sem chamada externa automática. A biblioteca só fala com o WhatsApp quando o seu código manda.

> ⚠️ **Projeto não oficial.** Não é afiliado ao WhatsApp nem à Meta. Use por sua conta e risco, de preferência testando primeiro num número secundário. Automação pode violar os Termos de Serviço do WhatsApp e resultar em banimento do número.

## O que tem dentro

| Área | O que dá para fazer |
|---|---|
| **Conexão** | QR code no terminal, código de pareamento, reconexão por motivo, presença online/digitando/gravando |
| **Mensagens** | Texto, imagem, vídeo, Live Photo, áudio, áudio de voz (PTT), documento, figurinha, localização, contato, reação, enquete, citar, editar, apagar, encaminhar, menções (inclusive `mentionAll` e `mentionAdmins`) |
| **Interativos** | Botões (resposta, link, ligação, copiar, catálogo, flow…), lista de opções, carrossel, álbum, produto, pedido, pagamento, evento |
| **Figurinhas** | Figurinha com áudio em 1 mensagem, pack de figurinhas, reação com figurinha, figurinha avatar (`isAvatar`), nome do pack e autor (EXIF) |
| **Grupos** | Criar, ver participantes, adicionar/remover/promover/rebaixar, link de convite, aprovar entrada, nome, descrição, foto, só admins falam, mensagens temporárias, sair |
| **Comunidades** | Criar, vincular e desvincular grupos, participantes, convites, configurações |
| **Canais** | Criar, seguir e deixar de seguir (sempre manual), ver informações, inscritos, reagir em postagem, buscar mensagens, estatísticas, diretório |
| **Status** | Postar, apagar, reagir, marcar visto, mencionar, status de grupo e apagar status de grupo |
| **Chamadas (VoIP)** | Ligar, chamada de grupo, tocar áudio/vídeo na call, fila de músicas, seek, posição, qualidade/bitrate do vídeo, reconectar mídia, aceitar, recusar, encerrar, mudo, mão levantada, reação, gravação |
| **Perfil e privacidade** | Nome, recado, foto, bloquear/desbloquear, lista de bloqueados, configurações de privacidade, etiquetas (labels) |
| **Comandos** | Motor de comandos embutido: prefixo, aliases, cooldown, permissões, menu automático |
| **Utilidades** | Baixar mídia recebida, miniatura, onda do áudio, view-once, LID ↔ número, verificar se número tem WhatsApp, protocolo `WAProto` completo |

## Instalação

Requer **Node.js 18 ou mais novo**. A instalação é pelo GitHub:

```bash
npm install github:nachtzinho/pandora-baileys
```

O pacote é **ESM**, então use `import` (não `require`) e coloque `"type": "module"` no seu `package.json`:

```json
{
  "type": "module"
}
```

```js
import makeWASocket from '@pandora/baileys'
```

> Para tocar música em chamada e converter figurinha com áudio, instale também o **ffmpeg** no sistema. Sem ele, o resto da biblioteca funciona normalmente.

## Exemplo completo: um bot funcionando

Crie um arquivo `bot.js` com o código abaixo, rode `node bot.js`, escaneie o QR code e mande `!ping` para o número conectado. É isso: bot no ar.

```js
import makeWASocket, { useMultiFileAuthState, DisconnectReason } from '@pandora/baileys'

async function conectar() {
    // A sessão fica salva nesta pasta. Nunca compartilhe ela:
    // quem tem a pasta, tem a conta logada.
    const { state, saveCreds } = await useMultiFileAuthState('auth_pandora')

    const sock = makeWASocket({
        auth: state,
        printQRInTerminal: true, // mostra o QR code no terminal
    })

    // Salva a sessão sempre que ela mudar
    sock.ev.on('creds.update', saveCreds)

    // Avisa quando conecta e reconecta se a conexão cair
    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
        if (connection === 'open') {
            console.log('🔮 Pandora conectada!')
        }
        if (connection === 'close') {
            const codigo = lastDisconnect?.error?.output?.statusCode
            const deslogado = codigo === DisconnectReason.loggedOut
            console.log('Conexão fechada:', codigo)
            if (!deslogado) conectar() // reconecta, menos se foi logout
        }
    })

    // Responde comandos
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return // 'notify' = mensagem ao vivo
        const msg = messages[0]
        if (!msg.message || msg.key.fromMe) return

        const texto = (msg.message.conversation
            || msg.message.extendedTextMessage?.text
            || '').trim().toLowerCase()

        const jid = msg.key.remoteJid // endereço da conversa

        if (texto === '!ping') {
            await sock.sendMessage(jid, { text: '🏓 Pong!' }, { quoted: msg })
        }

        if (texto === '!menu') {
            await sock.sendMessage(jid, {
                text: '🔮 *Menu da Pandora*\n\n!ping — testar\n!foto — receber uma foto\n!enquete — votar',
            })
        }

        if (texto === '!foto') {
            await sock.sendMessage(jid, {
                image: { url: 'https://exemplo.com/foto.jpg' },
                caption: 'Aqui está 📸',
            })
        }

        if (texto === '!enquete') {
            await sock.sendMessage(jid, {
                poll: { name: 'Qual o melhor?', values: ['Pandora', 'Outros'], selectableOptionsCount: 1 },
            })
        }
    })

    return sock
}

conectar()
```

Na primeira vez, escaneie o QR em **WhatsApp → Aparelhos conectados → Conectar um aparelho**. Nas próximas, a sessão salva conecta direto, sem QR.

### Conectar com código de pareamento

Sem QR: a biblioteca gera um código de 8 caracteres e você digita no celular em **Aparelhos conectados → Conectar com número de telefone**.

```js
import makeWASocket, { useMultiFileAuthState } from '@pandora/baileys'

const { state, saveCreds } = await useMultiFileAuthState('auth_pandora')
const sock = makeWASocket({ auth: state })

sock.ev.on('creds.update', saveCreds)

if (!sock.authState.creds.registered) {
    const numeroDoBot = '5511999999999' // DDI + DDD + número, só dígitos
    const codigo = await sock.requestPairingCode(numeroDoBot)
    console.log('Código de pareamento:', codigo)
}
```

> O número é o **do bot** (o que vai ficar conectado), com código do país e sem `+`, espaços ou traços.

## Endereços (JIDs)

Toda conversa tem um endereço chamado **JID**. É ele que você passa para enviar mensagem:

| Tipo | Formato | Exemplo |
|---|---|---|
| Privado | `numero@s.whatsapp.net` | `5511999999999@s.whatsapp.net` |
| Grupo | `id@g.us` | `120363000000000000@g.us` |
| Canal | `id@newsletter` | `120363000000000000@newsletter` |
| Status | `status@broadcast` | — |
| LID (número oculto) | `id@lid` | aparece em grupos novos; a biblioteca resolve para o número quando possível |

Nas mensagens recebidas, o JID da conversa vem em `msg.key.remoteJid` e o de quem enviou no grupo em `msg.key.participant`.

## Enviar mensagens

Tudo passa por `sock.sendMessage(jid, conteudo, opcoes)`. A opção `{ quoted: msg }` faz a resposta citar a mensagem original.

### Texto, mídia e mais

```js
import fs from 'node:fs'

// Texto com menção
await sock.sendMessage(jid, {
    text: 'Olá, @5511999999999!',
    mentions: ['5511999999999@s.whatsapp.net'],
})

// Imagem, vídeo e documento — por link, Buffer ou arquivo
await sock.sendMessage(jid, { image: { url: 'https://exemplo.com/foto.jpg' }, caption: 'Legenda' })
await sock.sendMessage(jid, { video: fs.readFileSync('video.mp4'), caption: 'Vídeo' })
await sock.sendMessage(jid, {
    document: { url: 'https://exemplo.com/doc.pdf' },
    mimetype: 'application/pdf',
    fileName: 'doc.pdf',
})

// Áudio comum e áudio de voz (PTT, o que mostra a onda)
await sock.sendMessage(jid, { audio: { url: 'https://exemplo.com/musica.mp3' }, mimetype: 'audio/mpeg' })
await sock.sendMessage(jid, { audio: fs.readFileSync('voz.ogg'), mimetype: 'audio/ogg; codecs=opus', ptt: true })

// Figurinha, localização e reação
await sock.sendMessage(jid, { sticker: fs.readFileSync('figu.webp') })
await sock.sendMessage(jid, { location: { degreesLatitude: -22.9068, degreesLongitude: -43.1729, name: 'Rio de Janeiro' } })
await sock.sendMessage(jid, { react: { text: '💜', key: msg.key } })

// Live Photo (foto em movimento): imagem + vídeo curto associados
await sock.sendMessage(jid, {
    livePhoto: { image: fs.readFileSync('foto.jpg'), video: fs.readFileSync('movimento.mp4'), caption: 'Segura pra ver mexer' },
})

// Figurinha avatar
await sock.sendMessage(jid, { sticker: fs.readFileSync('avatar.webp'), isAvatar: true })

// Marcar todos os admins do grupo (mentionAll: true marca todo mundo)
await sock.sendMessage(grupo, { text: 'Admins, olhem isso', mentionAdmins: true })

// Enquete
await sock.sendMessage(jid, { poll: { name: 'Qual o melhor?', values: ['Pandora', 'Outros'], selectableOptionsCount: 1 } })

// Apagar uma mensagem sua e editar uma já enviada
await sock.sendMessage(jid, { delete: msg.key })
await sock.sendMessage(jid, { text: 'Texto corrigido', edit: msg.key })
```

Também existem atalhos equivalentes: `sock.sendText(jid, texto)`, `sendImage`, `sendVideo`, `sendAudio`, `sendDocument`, `sendSticker`, `sendLocation`, `sendContact`, `sendReaction`, `sendForward` e `sendPoll(jid, nome, opcoes)`.

### Botões

Com o builder `Button`, você monta a mensagem botão por botão:

```js
import { Button } from '@pandora/baileys'

await new Button(sock)
    .setTitle('🔮 Pandora')
    .setBody('Escolha uma opção:')
    .setFooter('pandora-baileys')
    .reply('📋 Menu', 'menu')                                    // resposta rápida
    .url('🌐 Site', 'https://github.com/nachtzinho/pandora-baileys') // abre link
    .copy('📋 Copiar Pix', 'chave-pix-aqui')                     // copia o código
    .call('📞 Ligar', '+5511999999999')                          // liga para o número
    .send(jid)
```

Outros botões do builder: `select` (lista), `catalog`, `flow`, `openWebview`, `remind`, `address`, `sendLocation`, `reviewAndPay`, `orderDetails` e mais. Também dá para enviar direto pelo `sendMessage` com `interactiveButtons`, `templateButtons` ou `buttons`.

> Nem todo WhatsApp mostra botão (versões modificadas podem não renderizar). Para bot público, ofereça sempre um caminho por texto também, como `!menu`.

### Lista de opções (menu)

A lista é o formato clássico de menu de bot: um botão abre as categorias e a pessoa toca na opção.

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

Quando a pessoa toca numa opção, chega uma mensagem com o `rowId` escolhido — é só tratar no `messages.upsert` como qualquer comando.

### Figurinha com áudio (uma mensagem só)

A figurinha e o som vão **na mesma mensagem**, do jeito que o WhatsApp mostra figurinha com som. Requer `ffmpeg` no sistema para converter.

```js
// Vídeo curto vira figurinha animada com o som dele
await sock.sendMessage(jid, {
    stickerAudio: { video: fs.readFileSync('video.mp4'), packname: 'Pandora', author: 'nacht' },
})

// Imagem ou figurinha + um áudio separado
await sock.sendMessage(jid, {
    stickerAudio: { image: fs.readFileSync('foto.png'), audio: fs.readFileSync('som.mp3') },
})
```

Também dá para chamar a função direto: `import { sendStickerAudio } from '@pandora/baileys'`.

### Baixar mídia recebida

```js
import { downloadMediaMessage } from '@pandora/baileys'

const buffer = await downloadMediaMessage(msg, 'buffer', {})
fs.writeFileSync('baixado.jpg', buffer)
```

### Builders prontos

Além de `Button`, a biblioteca exporta builders fluentes para os formatos mais complexos: `Interactive`, `Carousel`, `Album`, `Poll`, `Payment`, `Order`, `Event`, `StickerPack`, `VerticalAlbum`, `GridImage`, `VideoGrid` e `A2UI` (respostas ricas estilo IA, com tabelas, código e cartões).

```js
import { Poll } from '@pandora/baileys'

await new Poll(sock)
    .name('Qual o melhor?')
    .options(['Pandora', 'Outros'])
    .send(jid)
```

## Mensagens agendadas

Agenda texto ou mídia pra enviar depois, com lista e cancelamento. Sem loja
persistente, a fila vive na memória do processo; passando
`scheduledMessageStore: { load, save }` na configuração, ela volta ao reiniciar.

```js
const agendada = await sock.sendMessage(jid, { text: 'boa noite 🌙' }, {
  scheduledTimestamp: Date.now() + 60_000 // Date, segundos Unix ou ms
})
sock.scheduledMessages.list('scheduled')
await sock.unscheduleMessage(agendada.id) // cancela antes de enviar
sock.ev.on('scheduled-message.update', e => console.log(e.id, e.status))
```

## Motor de comandos

Se o seu bot tem muitos comandos, a biblioteca já traz um motor pronto: prefixo, aliases, cooldown por usuário, permissões (dono/admin/grupo) e menu gerado sozinho. Você registra os comandos e ele escuta as mensagens por você.

```js
sock.cmd('ping', {
    aliases: ['p'],
    description: 'Testa se o bot está vivo',
    handler: async (ctx) => {
        await ctx.reply('🏓 Pong!')
    },
})

sock.cmd('ban', {
    description: 'Remove um membro do grupo',
    groupOnly: true,
    adminOnly: true,
    cooldown: '5s',
    handler: async (ctx) => {
        // ctx.args, ctx.sender, ctx.jid, ctx.msg…
    },
})
```

Também dá para registrar vários de uma vez com `sock.commands({ ... })`, padrões com `sock.match(regex, spec)` e carregar comandos de uma pasta com `sock.loadPlugins(pasta)`.

## Eventos

Tudo chega por `sock.ev.on(evento, handler)`:

| Evento | Quando dispara |
|---|---|
| `connection.update` | QR novo, conectando, aberto, fechado (com o motivo) |
| `creds.update` | A sessão mudou — ligue no `saveCreds` |
| `messages.upsert` | Mensagens novas (`notify` = ao vivo, `append` = histórico) |
| `messages.update` | Edição, entregue, lida |
| `messages.delete` | Mensagem apagada |
| `messages.reaction` | Reação colocada ou tirada |
| `message-receipt.update` | Recibos de leitura (tick azul) |
| `presence.update` | Alguém ficou online, digitando ou gravando |
| `chats.upsert` / `chats.update` / `chats.delete` | Conversas criadas, alteradas ou apagadas |
| `contacts.upsert` / `contacts.update` | Contatos |
| `groups.upsert` / `groups.update` | Grupos |
| `group-participants.update` | Entrou, saiu, virou admin ou perdeu admin |
| `group.join-request` | Pedido para entrar no grupo |
| `call` | Chamada recebida |
| `messaging-history.set` | Sincronização de histórico |
| `lid-mapping.update` | Mapeamento entre LID e número de telefone |
| `newsletter.reaction` / `newsletter.view` | Reações e visualizações em canal |
| `blocklist.update` | A lista de bloqueados mudou |

```js
// Dar boas-vindas a quem entra no grupo
sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    if (action === 'add') {
        await sock.sendMessage(id, { text: '👋 Bem-vindo(a) ao grupo!' })
    }
})

// Recusar chamada recebida automaticamente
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
const meta = await sock.groupMetadata(grupo.id) // nome, participantes, admins…
await sock.groupParticipantsUpdate(grupo.id, ['5511888888888@s.whatsapp.net'], 'add') // add | remove | promote | demote
await sock.groupUpdateSubject(grupo.id, 'Novo nome')
await sock.groupUpdateDescription(grupo.id, 'Nova descrição')
const convite = await sock.groupInviteCode(grupo.id) // código do link de convite
await sock.groupAcceptInvite(convite)
await sock.groupSettingUpdate(grupo.id, 'announcement') // só admins falam
await sock.groupLeave(grupo.id)

// Comunidades
const comunidade = await sock.communityCreate('Minha comunidade', 'Descrição')
await sock.communityLinkGroup(grupo.id, comunidade.id)

// Canais — seguir é SEMPRE manual, chamado pelo seu código
const canal = await sock.newsletterCreate('Meu canal', 'Descrição do canal')
await sock.newsletterFollow('120363000000000000@newsletter')
const info = await sock.newsletterMetadata('jid', '120363000000000000@newsletter')
await sock.newsletterReactMessage('120363000000000000@newsletter', 'id-da-postagem', '💜')
await sock.newsletterUnfollow('120363000000000000@newsletter')
```

## Status

```js
// Postar status para uma lista de contatos (a audiência)
const audiencia = ['5511999999999@s.whatsapp.net', '5511888888888@s.whatsapp.net']

const postado = await sock.sendStatus(
    { image: fs.readFileSync('foto.jpg'), caption: 'Boa noite 🌙' },
    { statusJidList: audiencia },
)

// Apagar o status que você postou
await sock.sendMessage('status@broadcast', { delete: postado.key })

// Reagir e marcar como visto o status de alguém
await sock.reactStatus(msg.key, '💜')
await sock.markStatusSeen(msg.key)

// Status de grupo: aparece para os membros daquele grupo
const statusGrupo = await sock.sendGroupStatus(grupoJid, { text: 'Aviso importante 📢' })
await sock.deleteGroupStatus(grupoJid, statusGrupo.key)
```

A audiência aceita JIDs de número (`@s.whatsapp.net`) e de LID (`@lid`) misturados; a biblioteca deduplica e resolve o que der.

## Chamadas (VoIP)

As chamadas ficam num export separado, `@pandora/baileys/voip`. Dá para ligar para uma pessoa, abrir chamada de grupo (quem quiser entra e escuta), tocar música e vídeo na call (arquivo, link ou imagem como câmera simulada), aceitar chamada recebida e gravar. Requer `ffmpeg`/`ffprobe` no sistema para tocar mídia.

```js
import Voip from '@pandora/baileys/voip'

const voip = new Voip(sock, { voipLogLevel: 'error' }) // log limpo, sem spam de diagnóstico

// Ligar para uma pessoa tocando uma música
const call = await voip.call('5511999999999', 'musica.mp3')
call.on('connected', () => console.log('Atendeu!'))
call.on('ended', (motivo) => console.log('Call acabou:', motivo))
call.on('error', (erro) => console.log('Erro na call:', erro.message))

// Chamada de grupo: nasce no grupo, quem quiser entra e escuta
const meta = await sock.groupMetadata(grupoJid)
const participantes = meta.participants.map(p => p.id)
const callGrupo = await voip.callGroup(grupoJid, participantes, 'musica.mp3')

// Fila de músicas, silêncio, vídeo e loop
await voip.call('5511999999999', ['musica1.mp3', 'musica2.mp3'])
await voip.call('5511999999999', 'silence')          // só liga, sem tocar nada
await voip.call('5511999999999', 'video.mp4', '480p') // chamada de vídeo
await voip.callGroup(grupoJid, participantes, 'video.mp4', '480p') // vídeo na call do grupo
console.log(callGrupo.diagnostics()) // relay, allocation/binding, RTP/SRTP, SSRC e rekey (sem chaves)
await voip.call('5511999999999', { image: 'foto.jpg' }) // câmera simulada: imagem em loop com zoom leve

// Controles durante a call
await call.playVideo('video.mp4')       // trocar/entrar vídeo no meio da call (arquivo, URL, Buffer ou { image })
await call.playVideo({ image: 'foto.jpg' }) // câmera simulada a partir de imagem
await call.stopVideo()                  // tirar o vídeo, áudio continua
call.isVideo                            // true se está passando vídeo
call.mute(true)        // mudo
call.react('💜')       // reagir na call
call.raiseHand(true)   // levantar a mão
await call.hangup()    // encerrar
```

Outros métodos: `voip.callMany(alvos, midia)` (várias ligações individuais), `voip.accept(callId, midia)`, `voip.reject(callId)`, `voip.onIncoming(handler)`, `voip.loadAudio(callId, fonte)` (trocar a música no meio), gravação com `voip.startRecording(callId)` / `voip.stopRecording(callId)` e um controlador pronto com `voip.createController()`.

> Toda call já nasce com um listener de erro interno: se algo falhar (por exemplo, ninguém atender até o tempo limite), a call encerra sozinha sem derrubar o seu bot. Mesmo assim, escute o evento `error` para saber o que aconteceu.

## Presença, leitura e perfil

```js
await sock.sendPresenceUpdate('composing', jid) // digitando… (available | unavailable | composing | recording | paused)
await sock.readMessages([msg.key])              // marca como lida (tick azul)
const foto = await sock.profilePictureUrl(jid, 'image')
const [resultado] = await sock.onWhatsApp('5511999999999') // { exists, jid }
await sock.updateProfileName('Pandora')
await sock.updateProfileStatus('Bot online 🔮')
await sock.updateBlockStatus(jid, 'block')      // block | unblock
```

## Onde guardar a sessão

| Função | Onde guarda |
|---|---|
| `useMultiFileAuthState(pasta)` | Uma pasta com vários arquivos JSON (recomendado para bot) |
| `useSingleFileAuthState(arquivo)` | Um único arquivo JSON |
| `useSqliteAuthState(opcoes)` | Banco SQLite |
| `useMongoDBAuthState(opcoes)` | MongoDB |
| `useKeyvAuthState(opcoes)` | Qualquer armazenamento Keyv (Redis, etc.) |

Todas retornam `{ state, saveCreds }`: passe `state` em `auth` e ligue `sock.ev.on('creds.update', saveCreds)`.

> A pasta/arquivo de sessão **é a conta logada**. Nunca envie para ninguém, nunca suba para o GitHub e faça backup se o número for importante. Se a sessão vazar, desconecte o aparelho no celular na hora.

## Configuração

`makeWASocket(config)` aceita, entre outras:

| Opção | Padrão | Para quê |
|---|---|---|
| `auth` | — | Sessão (obrigatório na prática) |
| `printQRInTerminal` | `false` | Mostra o QR code no terminal |
| `browser` | Chrome no macOS | Identidade do aparelho conectado que aparece no celular |
| `markOnlineOnConnect` | `true` | Ficar online ao conectar |
| `syncFullHistory` | `true` | Sincronizar o histórico de conversas |
| `fetchLiveWaWebVersion` | `false` | Buscar a versão do WhatsApp Web ao vivo (chamada externa; desligado por padrão) |
| `performanceMode` | `'balanced'` | `'high'`, `'low-memory'` ou `'nano'` para rodar muitas sessões com pouca memória |
| `autoStatus` | `false` | Ver/reagir status automaticamente (só se você ligar) |
| `cacheViewOnce` | ligado | Guardar a chave de mensagens de visualização única para conseguir abrir depois |
| `getMessage` | — | Buscar uma mensagem pela chave (usado em retry de mídia) |
| `cachedGroupMetadata` | — | Seu cache de informações de grupo, para acelerar envios |
| `logger` | interno | Logger compatível com pino |
| `version` | embutida | Versão do WhatsApp Web anunciada na conexão |

## Reconexão

A biblioteca **não** reconecta sozinha: quem decide é o seu código, olhando o motivo do fechamento em `connection.update`. Regra prática:

- `DisconnectReason.loggedOut` (401) — a sessão morreu. Apague a pasta de autenticação e pareie de novo. **Não** reconecte em loop.
- `connectionReplaced` (440) — outra sessão assumiu o número. Pare.
- `restartRequired` (515) — normal logo depois de parear. Reconecte na hora.
- `connectionClosed` (428), `connectionLost`/`timedOut` (408), `unavailableService` (503) — queda de rede. Reconecte esperando um pouco mais a cada tentativa.
- `forbidden` (403) — espere bastante antes de tentar de novo.

O [exemplo completo](#exemplo-completo-um-bot-funcionando) já faz o básico disso.

## Segurança e comportamento

- **Nada automático escondido:** a biblioteca não segue canais, não reage em postagens, não mostra banner, não injeta link de doação nas suas mensagens e não envia sua mídia para servidor de terceiro. Seguir canal (`newsletterFollow`) só acontece se o **seu código** chamar.
- **Sem chamada externa automática:** por padrão ela só conversa com o WhatsApp. A busca de versão ao vivo (`fetchLiveWaWebVersion`) vem desligada.
- **Sem scripts de instalação:** instalar o pacote não executa código nenhum na sua máquina.
- **Teste num número secundário** antes de colocar no número principal, e confira os canais seguidos e aparelhos conectados depois de parear.

## Problemas comuns

**O QR code não aparece** — passe `printQRInTerminal: true` na configuração, ou escute o evento `connection.update` e use o campo `qr` que ele entrega.

**Conectou e caiu logo em seguida com código 515** — é o `restartRequired`, normal após parear. Reconecte (o exemplo completo já faz isso).

**Código 401 toda vez** — a sessão foi deslogada. Apague a pasta de autenticação e pareie de novo.

**Botão não aparece para algumas pessoas** — alguns WhatsApps (principalmente modificados) não renderizam botão. Mantenha os comandos por texto funcionando junto.

**Figurinha com áudio ou música na call falha** — instale o `ffmpeg` (e o `ffprobe`, que vem junto) no sistema e tente de novo.

**Mensagem no grupo vem com `@lid` em vez do número** — é o identificador oculto do WhatsApp. Use `msg.key.participantAlt`, os participantes de `groupMetadata` ou escute `lid-mapping.update` para resolver o número real. Nunca trate o LID como se fosse telefone.

## Estrutura do pacote

```
src/
  index.js       → makeWASocket + 460 exports
  defaults.js    → configuração padrão
  socket/        → conexão, envio, conversas, grupos, canais, comunidades
  foundation/    → builders, respostas ricas, motor de comandos, performance
  utils/         → sessão, mídia, figurinha com áudio, status, view-once
  voip/          → chamadas (export @pandora/baileys/voip)
WAProto/         → protocolo do WhatsApp
```

## Licença

MIT — veja [LICENSE](LICENSE).
