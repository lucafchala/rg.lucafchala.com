// Tela do PIN. O PIN é conferido no servidor (POST /api/pin, ver _worker.js) e a
// sessão fica num cookie HttpOnly: a página só sabe SE há sessão, pelo
// data-sessao="1" do <html>. É esse atributo que troca o PIN pelo menu, no CSS,
// então quem já entrou não vê a tela do PIN piscar enquanto este arquivo chega.
const campo = document.getElementById('pin-input');
const erro = document.getElementById('pin-error');

async function conferePin() {
  const pin = campo.value.trim();
  if (!pin) return;
  let r = null;
  try {
    r = await fetch('/api/pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }), credentials: 'same-origin' });
  } catch { /* sem rede: a mensagem abaixo diz */ }
  if (r && r.status === 204) {
    document.documentElement.dataset.sessao = '1';
    return;
  }
  erro.textContent = !r ? 'Sem conexão. Tente de novo.'
    : r.status === 429 ? 'Muitas tentativas. Espere 15 minutos.'
    : r.status === 401 ? 'PIN incorreto.'
    : 'Não deu para conferir agora. Tente de novo.';
  campo.classList.add('error');
  campo.value = '';
  campo.focus();
}

document.getElementById('pin-btn').addEventListener('click', conferePin);
campo.addEventListener('keydown', (e) => { if (e.key === 'Enter') conferePin(); });
// A mensagem fica até a pessoa digitar de novo: sumindo sozinha em 1 s não dava
// tempo de ler.
campo.addEventListener('input', () => {
  campo.classList.remove('error');
  erro.textContent = '';
});
document.getElementById('sair').addEventListener('click', async () => {
  try { await fetch('/api/sair', { method: 'POST', credentials: 'same-origin' }); } catch { /* recarrega mesmo assim */ }
  location.reload();
});
