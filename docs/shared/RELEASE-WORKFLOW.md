# Entrega e piloto Chrome

## Estado e branches

Há duas branches permanentes:

- `experimental`: todo o desenvolvimento, incluindo funcionalidades novas (o congelamento de funcionalidades foi levantado em 2026-12-03). Tarefas curtas podem usar `claude/<tarefa>` a partir de `experimental`; são integradas de volta em `experimental` e apagadas depois.
- `main`: só trabalho terminado e verde. Não recebe commits directos; avança apenas por promoção de `experimental`.

Promoção: abrir um PR de `experimental` para `main`, esperar pelo job `validate` verde no commit exacto, rever e fazer merge com **Create a merge commit** (nunca squash nem rebase, que reescrevem os commits e fazem as duas linhas divergir). Depois, avançar `experimental` até `main` (`git merge --ff-only origin/main` seguido de push). Se entretanto tiverem entrado commits novos em `experimental`, usar `git merge origin/main` em vez do avanço directo. As versões publicadas serão tags `X.Y.Z` em `main`, sem `v`; a primeira será `0.2.2`. O Chrome "BOG Helper Stable" deve usar a última tag; o "BOG Helper Experimental" usa `experimental`.

Não promover para `main` antes da revisão independente, do job `validate` no commit exacto e das verificações autenticadas descritas abaixo. Não criar tags de versão antes dessa decisão. Merges para `main`, tags e releases pertencem à sessão Release, cada um com a aprovação do responsável.

O repositório é público, por decisão do responsável (confirmada em 2026-12-03). A protecção de `main` está activa no GitHub: PR obrigatório, job `validate` obrigatório e actualizado com `main`, resolução das conversas obrigatória, sem force push nem eliminação, também para administradores. O secret scanning e a push protection estão activos. Nunca guardar credenciais, tokens, URLs de administração Magento com chaves, dados de clientes ou evidência local no repositório. O workflow não faz merges, publicação ou escritas no produto.

A reorganização de 2026-12-03 removeu do GitHub as branches `develop` e `codex/release-baseline`, cujos commits estão em `experimental`. As outras branches `codex/*` existiam só localmente; as suas alterações estão em `experimental` como commits equivalentes. A tag `archive/experimental-2026-12-03` guarda o estado anterior à limpeza, incluindo `tmp/` e `coordination/`, que continuam públicos no histórico.

## Compilação reproduzível e candidato

Usar Node.js 22 e o `package-lock.json` versionado, num checkout limpo do commit candidato:

```sh
npm ci
npm test
npm run typecheck
npm run check:ui
npm run check:notion
npm run zip
```

`npm ci` executa `postinstall` para preparar os tipos WXT. Se a instalação tiver usado `--ignore-scripts`, executar `npm run postinstall` antes de verificar tipos. `pretypecheck` e `prezip` verificam toolkit, limites entre áreas e funcionalidades. `npm run zip` compila para Chrome e cria `.output/magento-helper-wxt-0.2.1-chrome.zip`; o nome acompanha a versão de `package.json`. O manifesto e os dois indicadores visuais usam essa mesma versão. Não se promete um ZIP binariamente idêntico entre máquinas.

O workflow corre em PR para `main`, push para `main`, `experimental` e `claude/**`, e execução manual. Tem um único job `validate`, permissões `contents: read` e publica apenas o ZIP candidato como artefacto de CI durante 14 dias. Guardar uma cópia local dos candidatos usados no piloto, com versão, SHA do commit, SHA-256 do ZIP, resultados e revisor. Esse artefacto não constitui aprovação de lançamento.

As versões das Actions foram consultadas nas páginas oficiais em 2026-11-10: [checkout v7.0.1](https://github.com/actions/checkout/releases/tag/v7.0.1), [setup-node v7.1.0](https://github.com/actions/setup-node/releases/tag/v7.1.0) e [upload-artifact v7.0.2](https://github.com/actions/upload-artifact/releases/tag/v7.0.2). O empacotamento usa o WXT já instalado, sem actualização geral de dependências.

## Instalação do piloto

Não há conta de programador Chrome nem lista de participantes definida. A publicação na Chrome Web Store fica adiada; este piloto usa o modo de programador.

1. Guardar o ZIP, o SHA-256 e o commit aprovados para teste. Extrair para uma pasta própria e versionada, por exemplo `BOG-Helper/0.2.1/<commit>/`. Não carregar directamente `.output/chrome-mv3`, que pode ser substituída por outra compilação, nem modificar a pasta da instalação estável.
2. Criar um perfil Chrome separado para o piloto. Abrir `chrome://extensions`, activar o modo de programador e escolher **Load unpacked**, seleccionando a pasta extraída que contém `manifest.json`. Consultar a [instalação oficial do Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked).
3. Confirmar versão `0.2.1`, caminho carregado e ausência de erros na página de extensões. Registar esses dados com o candidato. Manter apenas uma instalação do Helper activa nesse perfil.
4. Configurar o acesso Magento e, se necessário, Notion e modelos separadamente, nas definições locais. Não incluir tokens, palavras-passe, ficheiros de autenticação ou exportações de armazenamento no ZIP, Git, relatório ou mensagens. A configuração do perfil habitual não é copiada automaticamente para o perfil de piloto.

## Actualização e recuperação

Extensões carregadas desta forma não têm actualizações automáticas. Para uma nova candidata, conservar a pasta anterior e extrair o novo ZIP para outra pasta versionada. Com o identificador fixo, carregar uma pasta substitui o registo existente no perfil: carregar a nova pasta substitui a candidata anterior. Recarregar os separadores Magento e confirmar versão, permissões e configuração.

Desde a fixação da chave pública no manifesto (`key` em `wxt.config.ts`), o identificador da extensão é sempre `eebpgbhafbgfielomiflmmogplbdoaeg`, em qualquer pasta, e os dados locais mantêm-se entre actualizações na mesma pasta. A chave privada fica fora do repositório. Duas cópias com a mesma chave não coexistem no mesmo perfil: uma candidata de piloto precisa de um perfil Chrome próprio. As instalações anteriores (sem chave) têm outro identificador: removê-las e reintroduzir as definições.

## Instalador para colegas

Os colegas recebem só `scripts/install/install.cmd` e seguem [INSTALACAO-COLEGAS.md](INSTALACAO-COLEGAS.md). O instalador lê a última release do GitHub, descarrega `magento-helper-wxt-<versão>-chrome.zip`, verifica o SHA-256 (campo `digest` da API de releases ou, em alternativa, o ficheiro `<zip>.sha256` com o formato `<hex>  <nome>`), instala em `%LOCALAPPDATA%\BOG-Helper\current`, guarda as 3 versões mais recentes em `versions\` e coloca-se a si próprio em `%LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd`. O menu permite atualizar, verificar, reparar, voltar a qualquer release publicada e remover; `-Action Install|Check|Repair|Rollback|Remove` existe para apoio e testes (`npm run test:install`). Cada release tem de anexar o ZIP e o `install.cmd`; anexar também o `.sha256` é recomendado. Sempre que o `install.cmd` mudar, aumentar o marcador `# BOG-TOOL-VERSION` no ficheiro, senão as cópias instaladas não se atualizam. Uma release marcada como pre-release não é usada pelo instalador.

Se falhar, carregar novamente a pasta preservada da versão anterior (no mesmo perfil, substitui a candidata) ou usar um perfil Chrome separado. Recarregar os separadores e confirmar o caminho e a versão anteriores. Reconfigurar credenciais localmente se necessário. Esta recuperação repõe o código, não desfaz alterações em Magento, Notion, pastas de provas ou dados locais. As verificações do piloto são apenas de leitura.

A cópia local anterior à baseline (`tmp/release-backup-20261110-092644Z/`) ficou no checkout antigo, guardado como arquivo local fora do repositório: contém a compilação `0.2.0`, ficheiros locais, patch e `snapshot.json` com hashes. Essa pasta de compilação foi arquivada fielmente; ainda não foi confirmada como o caminho anteriormente carregado no Chrome, nem como versão estável validada. Não a publicar.

## Condições para promover para `main`

Executar no perfil de piloto autenticado e registar commit, ZIP, versão, percurso, resultado e limitações, sem dados sensíveis:

- **UI Magento:** abrir grelha e produto representativos; confirmar controlos nativos, separadores e menus, ausência de duplicação de controlos do Helper, visibilidade da árvore de categorias e raiz real `Default Category` seleccionada e activa. Não guardar formulários nem executar acções em massa.
- **Resolver:** consultar SKU simples e configurável conhecidos; confirmar identidade, ligações, origem/idade dos dados, variantes e tratamento de falhas. Comparar com factos visíveis no Magento sem gravar dados. Não confundir dados administrativos parciais com disponibilidade pública.
- **Disable -> Enable:** abrir a lista de prontidão de um produto desactivado; confirmar separação entre itens em falta, verificações manuais e evidência disponível. Não activar o produto, guardar o formulário ou enviar para Notion. Aprovação da lista não autoriza activação.

O verificador independente confirma os resultados e os bloqueios antes do PR `experimental` para `main`. CI verde não substitui estes percursos reais. Só depois da aprovação se decide a versão estável e a sua distribuição; publicação na loja requer preparação e autorização próprias.
