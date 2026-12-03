# BOG Helper: instalação para colegas

Guia curto para quem usa o BOG Helper no Chrome. Só precisa do ficheiro `install.cmd`, que recebe
de quem gere a extensão. Funciona apenas no Chrome, sem direitos de administrador.

## Primeira instalação

1. Guarde o `install.cmd` numa pasta sua (por exemplo, Transferências) e faça duplo clique.
2. Se o Windows mostrar "O Windows protegeu o computador", clique em **Mais informações** e depois
   em **Executar mesmo assim**. Isto acontece porque o ficheiro veio da internet.
3. O instalador descarrega a última versão, verifica-a e instala-a em
   `%LOCALAPPDATA%\BOG-Helper\current`. No fim, mostra os passos seguintes e abre o Chrome.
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

## Atualizar

1. Faça duplo clique no mesmo `install.cmd`.
2. No fim, abra `chrome://extensions` e clique em **Recarregar** (Reload) no BOG Helper.
3. Recarregue os separadores do Magento que estiverem abertos.

As definições mantêm-se entre atualizações.

## Se algo correr mal

- O instalador só altera a instalação depois de verificar o ficheiro descarregado. Se mostrar um
  erro, a versão anterior continua a funcionar, salvo se aparecer uma mensagem **ATENÇÃO**. Nesse
  caso, não volte a executar o instalador e fale com quem gere a extensão.
- Se a nova versão não funcionar, fale com quem gere a extensão. A versão anterior fica guardada
  em `%LOCALAPPDATA%\BOG-Helper\previous`. Para a repor:
  1. Na pasta onde está o `install.cmd`, clique com o botão direito num espaço vazio e escolha
     **Abrir no Terminal**.
  2. Escreva `.\install.cmd -Rollback` e carregue em Enter.
  3. Em `chrome://extensions`, clique em **Recarregar** (Reload) no BOG Helper.
- Não carregue a pasta `previous` diretamente no Chrome.
- "Limite de pedidos do GitHub": tente outra vez daqui a uma hora.

## Se já tinha uma versão antiga instalada

As versões antigas tinham outro identificador. Na primeira instalação com este instalador:

1. Anote as suas definições (sem as partilhar com ninguém).
2. Em `chrome://extensions`, **Remova** o BOG Helper antigo.
3. Siga a primeira instalação acima e volte a introduzir as definições.

Mantenha só uma cópia do BOG Helper em cada perfil do Chrome.
