-- Usuário da aplicação no banco, com o mínimo de poder.
-- Rodado por deploy/banco-usuario-app.sh como o DONO do banco (o superusuário do container).
-- Variáveis do psql: :app_role, :owner_role, :db_name, :'app_pw'.
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec

ALTER ROLE :"app_role" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 40 PASSWORD :'app_pw';
-- Consulta travada ou transação esquecida aberta não prendem o banco.
ALTER ROLE :"app_role" SET statement_timeout = '30s';
ALTER ROLE :"app_role" SET idle_in_transaction_session_timeout = '60s';

-- Ninguém além do dono e da aplicação conecta ou cria coisas no banco.
REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"db_name" TO :"app_role";
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app_role";

-- Dados: ler e gravar. Nada de criar, alterar ou apagar tabelas (TRUNCATE/DDL).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_role";
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO :"app_role";

-- Auditoria: a aplicação só acrescenta e lê. Nunca altera nem apaga (além da trava no banco).
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM :"app_role";
-- Controle das migrações: só o dono mexe.
REVOKE ALL ON schema_migrations FROM :"app_role";

-- Tabelas e sequências criadas pelas próximas migrações (pelo dono) já nascem liberadas.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO :"app_role";
