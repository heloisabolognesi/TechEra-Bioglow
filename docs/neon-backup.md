# Backup lógico do Neon via GitHub Actions

## Escopo e aprovação

O workflow `.github/workflows/neon-backup.yml` é exclusivamente manual (`workflow_dispatch`). Ele não possui gatilhos de `push`, `pull_request` ou `schedule`, não executa migrações e não faz deploy.

O job declara obrigatoriamente o GitHub Environment `neon-backup`. Antes de publicar a branch, esse environment deve ser criado em **Settings → Environments** com reviewers obrigatórios e sem bypass para administradores, conforme a política do repositório. Sem essa aprovação, o job não deve alcançar as etapas de acesso ao Neon.

A execução também exige a confirmação textual `BACKUP_AND_VALIDATE`. Mesmo com o environment aprovado, uma execução com outra confirmação é interrompida.

## Validação independente da branch Neon

Antes de abrir qualquer conexão PostgreSQL, o workflow consulta a API oficial do Neon em modo somente leitura:

```text
GET /projects/{project_id}/branches/{branch_id}
```

A resposta precisa confirmar independentemente:

- `project_id` igual ao projeto esperado;
- `branch.id` igual a `NEON_RESTORE_TEST_BRANCH_ID`;
- `branch.name` igual a `NEON_RESTORE_TEST_BRANCH_NAME`;
- a branch não é chamada `production`;
- a branch não é a branch default do projeto;
- os campos de identidade necessários estão presentes.

Se a API não responder, se o token não tiver acesso, se o formato da resposta mudar ou se qualquer campo necessário estiver ausente, o workflow falha fechado. Ele não usa hostname, nome do banco ou marcador SQL como substituto da validação API.

O endpoint oficial consultado é documentado pela API Neon como `GET /projects/{project_id}/branches/{branch_id}`. O token deve ter somente a capacidade mínima de leitura necessária para consultar projeto/branch. Se a modalidade de API key disponível na conta não permitir escopo somente leitura, essa limitação deve ser aceita explicitamente ou o workflow deve permanecer bloqueado.

## Compatibilidade pré-migração

A produção atual pode não possuir a coluna `public.bioglow_rounds.competition`. O workflow consulta essa condição antes do dump e salva apenas `0` ou `1` em `source-schema-state.txt`.

Depois da restauração, ele exige que o destino tenha exatamente o mesmo estado de schema observado na origem: sem a coluna antes da migração, a coluna não é exigida; com a coluna presente, ela precisa existir no destino. Nenhum SQL de alteração é executado e nenhuma coluna é criada pelo workflow.

A validação de dados não compara contagens obtidas por uma segunda transação na produção. Isso evita comparar uma leitura em outro momento com o snapshot transacional interno usado pelo `pg_dump`. A prova principal é a restauração completa do arquivo custom com `pg_restore --exit-on-error`, seguida pelas consultas no banco restaurado.

## Secrets do GitHub

Cadastrar em **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Uso | Permissões ou conteúdo mínimo |
| --- | --- | --- |
| `NEON_API_KEY_READONLY` | Token usado somente no `GET` da API Neon para validar a branch | Token com acesso mínimo de leitura ao projeto/branch; nunca usado para operações de escrita |
| `NEON_PROJECT_ID` | Identidade do projeto Neon esperado | Identificador do projeto; não é credencial de banco |
| `NEON_RESTORE_TEST_BRANCH_ID` | ID da branch Neon descartável esperado pela API e pelo marcador SQL | Identificador conferido contra a resposta API |
| `NEON_RESTORE_TEST_BRANCH_NAME` | Nome esperado da branch descartável | Deve ser diferente de `production` e conferido contra a resposta API |
| `NEON_PRODUCTION_READONLY_URL` | Conexão direta da branch Neon `production` usada pelo `pg_dump` | `CONNECT`, `USAGE` nos schemas necessários e `SELECT` em todas as tabelas e sequências; sem privilégios de escrita ou DDL |
| `NEON_RESTORE_TEST_URL` | Conexão direta para banco descartável separado | Permissões de proprietário/admin somente nesse banco de teste; nunca apontar para produção |
| `NEON_RESTORE_TEST_DATABASE` | Nome esperado do banco de destino, conferido com `current_database()` | Valor de identificação, sem privilégio de banco |
| `NEON_RESTORE_TEST_MARKER` | Marcador privado que identifica o destino autorizado | Valor exclusivo do banco descartável |
| `NEON_BACKUP_AGE_RECIPIENT` | Chave pública age usada para criptografar o dump antes do upload | Chave pública `age1...`; não é senha de banco |

As URLs devem ser diretas, sem pooling. O workflow rejeita hostname contendo `pooler`, exige database explícito e rejeita produção e teste com o mesmo hostname.

A role de produção precisa de `USAGE` nos schemas necessários, ausência de privilégio `CREATE` no banco, `SELECT` em todas as tabelas não sistêmicas e `SELECT` em todas as sequências não sistêmicas. Também precisa não ter `INSERT`, `UPDATE`, `DELETE` ou `TRUNCATE`. Se qualquer verificação falhar, o dump não começa.

A role de produção não precisa de `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `CREATE` ou `DROP`. O destino de restauração precisa poder criar objetos e inserir dados, mas esse acesso deve existir somente no banco descartável.

## TLS e CA

As conexões PostgreSQL usam:

```text
sslmode=verify-full
sslrootcert=system
channel_binding=require
```

O runner instala `ca-certificates` e atualiza o trust store antes de abrir conexões. O Neon recomenda `verify-full` e `channel_binding=require` para verificar o servidor e vincular a autenticação à sessão TLS.

Não existe fallback automático para `sslmode=require`. Se a versão do `libpq`, o trust store ou o certificado do endpoint não forem compatíveis com `verify-full`, o workflow falha fechado. Isso é intencional: é preferível não executar o backup a enfraquecer a validação TLS.

Fontes oficiais:

- [Neon — Connect to Neon securely](https://neon.com/docs/connect/connect-securely)
- [Neon — Security checklist](https://neon.com/docs/security/security-checklist)
- [Neon — Security overview](https://neon.com/docs/security/security-overview)

## Marcador do ambiente descartável

O marcador deve ser preparado manualmente e exclusivamente no banco/branch descartável, depois de confirmar a identidade exibida no Neon Console. O workflow não executa esse SQL automaticamente:

```sql
CREATE SCHEMA backup_guard;

CREATE TABLE backup_guard.identity (
  branch_id text PRIMARY KEY,
  environment text NOT NULL CHECK (environment = 'disposable'),
  marker text NOT NULL UNIQUE
);

INSERT INTO backup_guard.identity (branch_id, environment, marker)
VALUES ('br-EXEMPLO-DA-BRANCH-DE-TESTE', 'disposable', 'MARCADOR-ALEATORIO-FORA-DO-REPOSITORIO');
```

Antes de executar esse SQL, o operador deve abrir o projeto correto no Neon Console, selecionar a branch descartável cujo ID foi confirmado pela API e conferir que o nome não é `production` nem a branch default. O SQL nunca deve ser executado em produção.

O workflow verifica simultaneamente:

- identidade do projeto e da branch pela API Neon;
- nome da branch diferente de `production`;
- branch não default;
- `current_database()` igual a `NEON_RESTORE_TEST_DATABASE`;
- `branch_id` do marcador igual a `NEON_RESTORE_TEST_BRANCH_ID`;
- `environment` igual a `disposable`;
- marcador igual a `NEON_RESTORE_TEST_MARKER`;
- nenhum hostname igual ao endpoint de produção;
- ausência de tabelas de usuário fora do schema `backup_guard`.

Se qualquer verificação falhar ou se já houver tabelas de usuário, a restauração é interrompida antes de `pg_restore`. O schema `backup_guard` é excluído da contagem de tabelas vazias e não é sobrescrito pelo dump público.

O marcador fornece uma defesa operacional adicional, mas não substitui a validação independente pela API. Ele também depende de nunca ser copiado para produção.

## Criptografia autenticada com age

O dump plaintext existe apenas no runner durante a geração e a restauração. Após a validação, o workflow usa `age` com a chave pública `NEON_BACKUP_AGE_RECIPIENT` e remove o plaintext antes do upload.

`age` usa criptografia autenticada. Se o arquivo `.age` for adulterado, truncado ou corrompido, a descriptografia falhará antes que o arquivo possa ser entregue a `pg_restore`. O checksum SHA-256 enviado junto serve como verificação adicional contra corrupção acidental, mas a autenticidade criptográfica vem do próprio `age`.

A chave pública deve ser gerada fora do repositório e fora do workflow. A identidade privada correspondente deve ser armazenada separadamente, em cofre de segredos ou mídia offline criptografada. Ela não deve ser cadastrada no workflow de backup, colocada no repositório ou enviada pelo chat.

Para recuperar um backup, um operador autorizado deve baixar o artefato privado, verificar o checksum, descriptografar o `.age` com a identidade privada correspondente em diretório protegido, restaurar o `.dump` somente em outro ambiente descartável e remover o plaintext depois. A rotação de chave exige manter a identidade antiga até o fim da retenção dos artefatos cifrados com ela.

## Logs, artefatos e cleanup

Os comandos de banco, `pg_dump`, `pg_restore`, consulta da API e `age` redirecionam erros detalhados para arquivos temporários no runner. O log do GitHub recebe apenas mensagens genéricas de falha. Os arquivos temporários são removidos pelo cleanup `if: always()`.

Essa abordagem reduz o risco de mensagens PostgreSQL revelarem valores de linhas, chaves ou detalhes de constraints. O nome de etapas, códigos de falha e mensagens genéricas continuam disponíveis para diagnóstico. O conteúdo de erros detalhados não é publicado como artefato.

O artefato contém somente:

- arquivo `.age` criptografado;
- checksum do `.age`;
- TOC do `pg_restore`;
- estado da coluna `competition`;
- contagens pós-restauração.

O backup não é publicado em Release, página pública ou URL pública. O artefato é privado para usuários autorizados ao repositório e tem retenção de 7 dias. O dump plaintext, `.pgpass`, arquivo de configuração, resposta da API, SQL do marcador, erros e arquivo `.age` temporário são removidos do runner, inclusive em caso de falha.

O workflow usa `--no-owner --no-acl` para tornar a restauração portátil. O backup contém schema e dados, mas não roles, ownerships ou ACLs do cluster.

## Como habilitar depois da aprovação

1. Criar o GitHub Environment `neon-backup` com reviewers obrigatórios e sem bypass.
2. Criar ou confirmar a branch Neon descartável e obter seu ID real pela API/Console.
3. Confirmar manualmente o projeto, o nome da branch, o database e o endpoint direto.
4. Preparar o marcador `backup_guard.identity` somente nessa branch descartável.
5. Publicar os dois arquivos em uma branch de revisão; não fazer merge na `main`.
6. Cadastrar os nove secrets documentados acima.
7. Abrir **Actions → Neon logical backup → Run workflow**.
8. Selecionar a branch de revisão e informar exatamente `BACKUP_AND_VALIDATE`.
9. Aprovar o job no environment `neon-backup`.
10. Considerar o backup válido somente se a restauração isolada, a validação condicional do schema e as consultas pós-restauração concluírem com sucesso.

Nenhum secret deve ser colado em issues, pull requests, logs, arquivos `.env`, commits ou mensagens de chat.
