// Abas dos guias de digitalizar, enviar e imprimir. O botão diz em data-aba qual
// painel abre.
const abas = document.querySelectorAll('.tab[data-aba]');
for (const aba of abas) {
  aba.addEventListener('click', () => {
    for (const a of abas) {
      a.classList.toggle('active', a === aba);
      a.setAttribute('aria-pressed', String(a === aba));
      document.getElementById(a.dataset.aba).classList.toggle('active', a === aba);
    }
  });
}
