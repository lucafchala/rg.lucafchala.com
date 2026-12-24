# rg.lucafchala.com

Guias para digitalizar, enviar, receber e imprimir o RG, atrás de um PIN. Cloudflare Pages, sem build; cada push na `main` publica.

| Arquivo | O que é |
|---|---|
| `index.html` | Tela do PIN e, com sessão, o menu |
| `catalog.html` | "O que você precisa?": leva ao guia certo. **Fora do menu** enquanto os seis itens são de exemplo; para voltar, preencha e tire o comentário no `index.html` |
| `scan.html`, `send.html`, `receive.html`, `print.html` | Os quatro guias. O de enviar não traz número nem e-mail: diz para mandar a quem passou o guia |
| `_worker.js` | Confere o PIN, protege os guias e põe o aviso de álbum |
| `destaque.css` | Estilo do aviso de álbum |
| `_headers` | Cabeçalhos de segurança, os mesmos que o `_worker.js` põe em toda resposta (CSP: nada carrega de fora nem sai para fora). Mude os dois juntos; um teste compara |

## PIN (conferido no servidor)

- **Quem confere é o `_worker.js`, não a página.** A tela do PIN manda `POST /api/pin` com `{pin}`; o Worker compara `SHA-256("rg::" + pin)` com a variável `PIN_HASH` em tempo constante. A página nunca recebe o PIN nem o hash.
- **Sessão:** PIN certo → cookie `rg_sessao` (`HttpOnly`, `Secure`, `SameSite=Strict`, 12 h), assinado com HMAC. "Sair da sessão" chama `POST /api/sair`, que apaga o cookie.
- **Fechado por padrão:** sem sessão válida só saem a página inicial, `destaque.css` e `fonts/`; qualquer outro endereço responde `302` para `/`. Arquivo novo que precise ser público entra em `livre()`, no `_worker.js` (`node --test tests/*.test.mjs` confere). A página inicial recebe `<html data-sessao="1">` quando já há sessão e abre o menu direto.
- **Limite:** 5 erros a cada 15 minutos por IP (IPv6 conta pelo /64); depois, `429`. O contador fica no Cache API, por data center (não há KV neste projeto) e não é atômico: uma rajada de pedidos simultâneos ainda passa algumas tentativas a mais.
- **Variáveis** (painel do Cloudflare Pages): `PIN_HASH` (obrigatória; sem ela, guias fechados e `503` no POST) e `SESSAO_SEGREDO` (opcional, chave do HMAC; sem ela a chave sai do `PIN_HASH`).
- **Até 12/2026 o hash ia dentro da página.** Quem guardou aquele valor ainda consegue testar PINs fora do site, e forjar o cookie enquanto a chave sair do `PIN_HASH`. Trocar o PIN (novo `PIN_HASH`) fecha as duas coisas.

## Aviso de lançamento de álbum (fotos)

Quando o fotos.lucafchala.com lança um álbum com **"Destaque máximo no site"** marcado, a tela do PIN mostra, logo acima do cadeado, um cartão azul: "TURMA 2026 · COLÉGIO SANTA CRUZ **Entre Nós** · o álbum está no ar · Ver o álbum →". No celular é uma linha só: o título e "Ver o álbum →". Em 21/12/2026 o destaque está ligado, com o Entre Nós; quando for desligado no painel do fotos, a tela volta ao normal.

- **Posto pelo servidor, sem script na página.** O `_worker.js` (bloco no fim do arquivo) pergunta a `https://fotos.lucafchala.com/api/destaque` e põe o cartão depois do `<body>` e o `/destaque.css` no `<head>`. A página guarda dados de documento, então não roda script de outra origem.
- **Só na página inicial** (a do PIN). Impressão, catálogo e guias ficam de fora.
- **A resposta do fotos é dado de fora:** passam só o título, o selo e um link `https:` de álbum conhecido (`HOSTS_DE_ALBUM`), tudo escapado. Se o fotos estiver fora ou lento (2 s), a página sai sem o cartão e o PIN segue normal.
- **Custo:** uma pergunta ao fotos a cada 5 min por local da Cloudflare (1 min depois de uma falha).
- **Layout:** com o cartão, o `body` vira coluna (`body:has(> .lfc-dq)` no `index.html`).
- **Fechar (×):** um checkbox com CSS. Esconde naquela visita e volta na próxima.
- **Mesma lógica em outros sites:** é a de `functions/_lib/destaque-servidor.js` em keys, pays e proof, colada no `_worker.js`; mudou lá, mude aqui. O quadro de todos os sites está no `docs/ALBUM.md` do fotos ("Aviso nos outros sites").
- **Domínio novo de álbum no fotos** (`DOMINIOS_DE_ALBUM`) precisa entrar em `HOSTS_DE_ALBUM`.
