# Alertas de Preço

Aplicação web (PWA) para definires um limite de preço e receberes uma notificação no telemóvel Android quando ele é atingido. Funciona no browser do telemóvel e pode ser instalada no ecrã principal.

```
Telemóvel (PWA) ──► Servidor Node ──► Binance / Coinbase / Yahoo Finance  (preços)
                        │
                        └──► ntfy ──► app ntfy no Android  (notificação)

TradingView (alerta com webhook) ──► Servidor ──► ntfy ──► Android
```

## Sobre a "ligação ao TradingView"

O TradingView **não tem API pública de preços**, por isso a app não consegue "ligar-se" a ele para ler cotações. Faz duas coisas:

1. **Aceita símbolos no formato do TradingView** (`BINANCE:BTCUSDT`, `NASDAQ:AAPL`, `FX:EURUSD`…) e vai buscar o preço a fontes abertas (Binance e Coinbase para cripto, Yahoo Finance para o resto). Cripto é em tempo real; algumas bolsas no Yahoo podem ter atraso de alguns minutos.
2. **Recebe webhooks dos alertas do TradingView.** É a ligação real: o motor de alertas do TradingView (indicadores, estratégias, preço em tempo real) dispara o webhook e a mensagem chega ao telemóvel. Ver a secção abaixo.

## Arrancar

Requer Node 20 ou superior. Não há dependências para instalar.

```bash
node server.js
```

No primeiro arranque o servidor mostra o **token de acesso** e o **tópico ntfy**, e guarda-os em `data/config.json`. Abre `http://localhost:3000` e entra com o token.

## No telemóvel Android

1. Abre o endereço do servidor no Chrome. Se o servidor mostrou o link com `/#t=TOKEN`, usa esse: entra sem escrever o token.
2. Menu ⋮ do Chrome → **Instalar aplicação**, ou **Definições → Instalar** dentro da app. A instalação só aparece em HTTPS (ver "Pôr online").
3. Instala a app **ntfy** (Google Play ou F-Droid), toca em **+** e subscreve o tópico que aparece em **Definições** da app.
4. Em **Definições → Enviar notificação de teste** confirma que chega.

Cria alertas com o botão **+**: escreve o símbolo, vê o preço atual, escolhe *acima de* / *abaixo de* e o limite (ou usa os atalhos ±5% / ±10%). Cada alerta dispara **uma vez**, a não ser que marques *Repetir*: nesse caso volta a avisar sempre que o preço sair do limite e o voltar a cruzar.

## Pôr online (24/7)

O servidor tem de estar sempre ligado, porque é ele que vigia os preços. Serviços gratuitos que "adormecem" sem tráfego (por exemplo o plano gratuito do Render) **não servem**.

```bash
docker compose up -d
docker compose logs   # mostra o token e o tópico no primeiro arranque
```

Para acederes de fora de casa em HTTPS (necessário para instalar a PWA e para o webhook), uma das opções:

- **Cloudflare Tunnel**: aponta um domínio teu para `http://localhost:3000`, sem abrir portas no router.
- **Tailscale**: `tailscale serve` (só nos teus dispositivos) ou `tailscale funnel` (público, necessário para o webhook).
- **VPS** com Caddy ou nginx à frente (`reverse_proxy localhost:3000`).

Define `PUBLIC_URL` (o link abre a app ao tocar na notificação) e, se estiveres atrás de um proxy, `TRUST_PROXY=1`.

## Webhook do TradingView

1. Em **Definições** da app copia o URL do webhook.
2. No TradingView, ao criar um alerta, ativa **Webhook URL** nas notificações e cola-o.
3. Na mensagem do alerta escreve texto simples, por exemplo `{{ticker}} fechou a {{close}}`, ou JSON: `{"title":"{{ticker}}","message":"RSI acima de 70"}`.

Segundo a [documentação do TradingView](https://www.tradingview.com/support/solutions/43000529348-about-webhooks/): é preciso ter a autenticação de dois fatores ativa, só são aceites as portas 80 e 443, o pedido é cancelado se o servidor demorar mais de 3 s, e IPv6 não é suportado. Os webhooks costumam exigir um plano pago; confirma na tua conta.

## Símbolos suportados

| Formato | Exemplo | Fonte |
|---|---|---|
| Binance, Bybit, OKX, Bitget, KuCoin, MEXC | `BINANCE:BTCUSDT` | Binance |
| Coinbase, Kraken, Bitstamp, Bitfinex, Gemini | `COINBASE:ETHUSD` | Coinbase |
| Bolsas dos EUA | `NASDAQ:AAPL`, `NYSE:KO` | Yahoo |
| Forex | `FX:EURUSD`, `OANDA:GBPUSD` | Yahoo |
| Índices e matérias-primas | `TVC:SPX`, `TVC:DAX`, `OANDA:XAUUSD`, `TVC:USOIL` | Yahoo (ouro, prata e petróleo usam futuros) |
| Europa e outras | `XETR:SAP`, `LSE:VOD`, `MIL:ENI`, `BME:SAN` | Yahoo |
| Qualquer ticker do Yahoo | `YAHOO:EDP.LS`, `YAHOO:ASML.AS` | Yahoo |

A Euronext tem várias praças, por isso usa o prefixo `YAHOO:` com o sufixo certo: `.LS` Lisboa, `.PA` Paris, `.AS` Amesterdão, `.BR` Bruxelas. Ações do Reino Unido cotam em pence (`GBp`): o limite tem de estar na mesma unidade que o preço mostrado.

## Variáveis de ambiente

| Variável | Predefinição | Descrição |
|---|---|---|
| `PORT` | `3000` | Porta HTTP |
| `DATA_DIR` | `./data` | Onde ficam `config.json` e `state.json` |
| `POLL_SECONDS` | `30` | Intervalo de verificação dos preços (mínimo 2) |
| `APP_TOKEN` | gerado | Token de acesso à app (mín. 12 caracteres) |
| `NTFY_TOPIC` | gerado | Tópico ntfy |
| `NTFY_SERVER` | `https://ntfy.sh` | Servidor ntfy (podes alojar o teu) |
| `WEBHOOK_SECRET` | gerado | Parte secreta do URL do webhook |
| `PUBLIC_URL` | — | URL público; abre a app ao tocar na notificação |
| `TRUST_PROXY` | — | `1` para ler o IP real em `X-Forwarded-For` |

## Segurança

- O **tópico ntfy funciona como palavra-passe** no ntfy.sh público: quem o souber lê as tuas notificações. O valor gerado é aleatório; não o partilhes. Para privacidade total, aloja o teu servidor ntfy e define `NTFY_SERVER`.
- A API exige o token (comparação em tempo constante, com limite de tentativas falhadas). Usa sempre HTTPS fora de casa.
- O URL do webhook contém um segredo: trata-o como uma palavra-passe.

## Testes

```bash
npm test
```

Arranca o servidor real com preços e ntfy simulados e verifica: disparo único, alertas repetíveis, pausa, validações, webhook, persistência após reinício e segurança básica.
