# ☁️ Serverless BI Studio — Governança de Dashboards HTML na AWS

> **Arquitetura 100% Serverless na AWS** para resolver a *"febre dos dashboards em HTML"* gerados por IA — unindo a agilidade de criar painéis em minutos com **governança real** (Catálogo Centralizado, Portal BI, Link Público, Auth Gate com Token Expirável, Row-Level Security e Auditoria) e **custo zero de licença por leitor**.

![Arquitetura de Governança de Dashboards HTML na AWS](./fluxo_arquitetura_s3_html.png)

---

## 🎯 O Problema que esta Arquitetura Resolve

Com IA generativa, qualquer analista consegue criar um dashboard HTML bonito em poucos minutos. Porém, no dia a dia corporativo, isso cria dois extremos:

1. **HTMLs soltos sem governança:** arquivos enviados por chat/e-mail, dados chumbados no código, sem fonte única da verdade, sem controle de acesso e sem rastreabilidade.
2. **BI Tradicional (ex.: AWS QuickSight):** oferece governança, mas o ciclo até um pedido comercial ir para o ar leva de **3 a 10 dias úteis** devido à dupla orquestração de **Dataset SPICE** (`S3 atualizado ≠ QuickSight atualizado`), construção manual rígida e custo mensal recorrente por usuário leitor.

---

## 🏗️ Arquitetura Serverless na AWS

1. **S3 — Bucket Tradicional (100% Privado):** o Data Lake corporativo (Apache Parquet + Amazon Athena) permanece totalmente isolado da web.
2. **AWS Lambda (Python + DuckDB + dbt):** motor de movimentação que sincroniza apenas os Parquets necessários para a subpasta do painel e gera um **JSON leve de metadados/schema** (colunas, tipos, min/max e amostras) — permitindo que qualquer IA crie o dashboard **sem nunca ler milhões de linhas**.
3. **S3 — Bucket Habilitado para HTML:** 2º bucket S3 dedicado com *Static Website Hosting*, separado do Data Lake.
4. **HTML Pai — Painel Principal (Portal BI):** catálogo centralizado que elimina links perdidos; usuários internos fazem login único e navegam nos painéis permitidos sem token.
5. **Subpasta Versionada por Dashboard (`/dashboards/<painel_v1>/`):**
   - `fonte.parquet` — dados reais lidos diretamente via DuckDB (zero SPICE).
   - `schema_metadata.json` — metadados leves para consumo de IA.
   - `index.html` — dashboard interativo em Chart.js v4 (URL de acesso).
   - `access.json` — manifesto de permissões e regras de RLS sincronizado com **DynamoDB + AWS SES**.

---

## ⚖️ Comparativo: AWS QuickSight vs. BI HTML Serverless + IA

| Critério | AWS QuickSight (Tradicional) | BI HTML Serverless + IA (AWS) |
| :--- | :--- | :--- |
| **Lead Time (Pedido → Ar)** | 3 a 10 dias úteis | **Minutos** |
| **Orquestração / SPICE** | Dupla (ETL S3 + Refresh SPICE) | **Direta** (Parquet via DuckDB, zero SPICE) |
| **Construção & UX** | Manual / layout rígido | **Linguagem natural via Metadados** (IA interna ou externa) |
| **Custo por Leitor** | Licença mensal por usuário | **R$ 0** (S3 Static Serverless) |
| **Governança & Acesso** | Conta + licença obrigatória | **Portal BI + Token/SES + Link Público + RLS + Auditoria** |

---

## ✨ Principais Funcionalidades Implementadas

- **Explorer de Buckets AWS S3 + DuckDB:** leitura direta de `.parquet` no S3 (ou upload de `.csv` com conversão automática para Parquet ZSTD) e extração instantânea de schema/metadados.
- **Agnóstico de IA (Interna ou Externa):**
  - Gere dashboards HTML + Chart.js direto na tela (API Key mantida apenas em memória de sessão, nunca gravada em disco), **ou**
  - Clique em **📋 Gerar Contexto p/ IA Externa**, copie o prompt com caminho oficial + schema JSON, gere o HTML no Gemini/ChatGPT/Claude e use **📥 Colar HTML Pronto** — o motor DuckDB injeta `window.DV_DATA` + suporte a RLS automaticamente.
- **Governança Completa (DynamoDB Single-Table + S3 + AWS SES):**
  - **🏢 Usuários Internos:** Portal BI (`/portal.html`) com login unificado (hash SHA-256 iterado com salt).
  - **🔑 Usuários Externos:** URL protegida com **Auth Gate**, token expirável/revogável e envio automático via **AWS SES**.
  - **🌐 Link Público em 1 Clique:** alterne qualquer painel entre *Protegido* e *Link Público (sem token)* na publicação ou na aba Governança.
  - **🛡️ Row-Level Security (RLS) & Auditoria:** filtro linha a linha em tempo de execução + log completo de acessos (`ACCESS_LOG`).

---

## 🚀 Como Executar Localmente

### Pré-requisitos
- **Node.js** 18+
- **Python 3** com `boto3` (`pip install boto3`)
- **DuckDB CLI** instalado no PATH
- Credenciais AWS configuradas no `.env` (veja `.env.example`)

### Passo a passo
```bash
# 1. Clone o repositório
git clone https://github.com/deividsr2/serverless-bi-html-aws.git
cd serverless-bi-html-aws

# 2. Configure suas variáveis de ambiente (NUNCA versione o .env)
cp .env.example .env

# 3. Inicie o servidor local
node server.js
```

Acesse no navegador:
- **Studio & Governança:** `http://localhost:3050`
- **Portal BI (Usuários Internos):** `http://localhost:3050/portal.html`

---

## 🔒 Segurança & Privacidade
- Nenhum dado real, credencial AWS, token de acesso ou arquivo `.parquet` está versionado neste repositório (`.env`, `data/`, `generated/` e `*.parquet` estão no `.gitignore`).
- API Keys de modelos de IA informadas na interface ficam restritas à sessão atual e nunca são gravadas em disco.
