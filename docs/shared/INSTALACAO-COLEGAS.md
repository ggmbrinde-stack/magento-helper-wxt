# BOG Helper: instalação para colegas

Guia curto para quem usa o BOG Helper no Chrome. Só precisa do ficheiro `install.cmd`, que recebe
de quem gere a extensão. Funciona apenas no Chrome, sem direitos de administrador.

## Primeira instalação

1. Guarde o `install.cmd` numa pasta sua (por exemplo, Transferências) e faça duplo clique.
2. Se o Windows mostrar "O Windows protegeu o computador", clique em **Mais informações** e depois
   em **Executar mesmo assim**. Isto acontece porque o ficheiro veio da internet.
3. O instalador descarrega a última versão, verifica-a e instala-a em
   `%LOCALAPPDATA%\BOG-Helper\current`. Também guarda a ferramenta BOG Helper em
   `%LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd`, para as próximas vezes. No fim, mostra os passos
   seguintes e abre o Chrome.
4. No Chrome, abra `chrome://extensions`.
5. Ative o **Modo de programador** (Developer mode), no canto superior direito.
6. Clique em **Carregar expandida** (Load unpacked). O instalador já copiou o caminho da pasta
   `current`: na janela que abre, clique na barra de endereço no topo, carregue em **Ctrl+V** e
   **Enter**, e depois em **Selecionar pasta**. (A pasta `AppData` está oculta, por isso é mais
   fácil colar o caminho do que procurá-la.)
7. Confirme que o BOG Helper aparece sem erros e com a versão indicada pelo instalador.
8. Abra as definições da extensão e configure o acesso (Magento e, se aplicável, Notion). Os dados
   ficam só no seu Chrome; nunca os envie por mensagem ou email.

O Chrome pode mostrar um aviso sobre extensões em modo de programador. É esperado; pode fechá-lo.

## Abrir a ferramenta BOG Helper

Depois da primeira instalação, abra a ferramenta assim:

1. Carregue em **Windows + R**.
2. Escreva `%LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd` e carregue em **Enter**.

Também pode fazer duplo clique no `install.cmd` original, se ainda o tiver. Aparece um menu (use as
setas e **Enter**, ou o número da opção):

1. **Instalar ou atualizar**: instala a versão mais recente. Fica selecionada quando há uma nova.
2. **Verificar instalação**: confirma que os ficheiros estão corretos e em que perfil do Chrome o
   BOG Helper está carregado. Não altera a extensão; os problemas com o Chrome corrigem-se em
   `chrome://extensions`.
3. **Reparar**: corrige ficheiros em falta ou alterados.
4. **Voltar a uma versão anterior**: mostra todas as versões publicadas; as marcadas
   "(guardada)" também funcionam sem internet.
5. **Remover**: apaga os ficheiros do BOG Helper deste computador.
6. **Abrir pasta** e 7. **Sair**.

## Atualizar

1. Abra a ferramenta e escolha **Instalar ou atualizar**.
2. No fim, abra `chrome://extensions` e clique em **Recarregar** (Reload) no BOG Helper.
3. Recarregue os separadores do Magento que estiverem abertos.

As definições mantêm-se entre atualizações.

## Se algo correr mal

- A ferramenta só altera a instalação depois de verificar o ficheiro descarregado. Se mostrar um
  erro, a versão anterior continua a funcionar, salvo se aparecer uma mensagem **ATENÇÃO**. Nesse
  caso, não volte a executar a ferramenta e fale com quem gere a extensão.
- Se algo não parecer bem, escolha **Verificar instalação** e depois **Reparar**.
- Se a nova versão não funcionar, escolha **Voltar a uma versão anterior**, escolha a versão e
  depois clique em **Recarregar** (Reload) no BOG Helper, em `chrome://extensions`.
- O Chrome deve carregar sempre a pasta `current`. Não carregue outras pastas do BOG Helper.
- "Limite de pedidos do GitHub": tente outra vez daqui a uma hora.
- Para quem dá apoio: o ficheiro de registo (log) fica em
  `%LOCALAPPDATA%\BOG-Helper\logs\bog-helper.log`. Se a ferramenta deixar de abrir, apague
  `%LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd` e execute de novo o `install.cmd` original. A
  extensão instalada não é afetada.

## Remover

Escolha **Remover** na ferramenta e depois, em `chrome://extensions`, clique em **Remover** no BOG
Helper. O ficheiro de registo (log) fica guardado.

## Se já tinha uma versão antiga instalada

As versões antigas tinham outro identificador. Na primeira instalação com este instalador:

1. Anote as suas definições (sem as partilhar com ninguém).
2. Em `chrome://extensions`, **Remova** o BOG Helper antigo.
3. Siga a primeira instalação acima e volte a introduzir as definições.

Mantenha só uma cópia do BOG Helper em cada perfil do Chrome.
