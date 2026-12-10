const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 3050;
const ROOT_DIR = __dirname;
const IS_LAMBDA = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);
if (IS_LAMBDA) {
  process.env.HOME = '/tmp';
}
const DATA_DIR = IS_LAMBDA ? '/tmp/dv_data' : path.join(ROOT_DIR, 'data');
const GENERATED_DIR = IS_LAMBDA ? '/tmp/dv_generated' : path.join(ROOT_DIR, 'generated');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

[DATA_DIR, GENERATED_DIR, PUBLIC_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Load .env configuration (merges process.env first for AWS Lambda / containers)
function loadEnv() {
  const env = { ...process.env };
  const envPath = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx !== -1) {
        const k = trimmed.substring(0, idx).trim();
        const v = trimmed.substring(idx + 1).trim().replace(/^['"]|['"]$/g, '');
        if (!env[k]) {
          env[k] = v;
          process.env[k] = v;
        }
      }
    }
  }
  return env;
}
const ENV = loadEnv();
const DEMO_MODE = String(process.env.DEMO_MODE || ENV.DEMO_MODE || '').toLowerCase() === 'true';
const DEMO_DATA_DIR = path.join(ROOT_DIR, 'demo_data');

const DEMO_VIRTUAL_FILES = [
  { folder: 'futebol/', name: 'brasileirao_2026_evolucao_38_rodadas.parquet', key: 'futebol/brasileirao_2026_evolucao_38_rodadas.parquet' },
  { folder: 'futebol/', name: 'brasileirao_2026_classificacao.parquet', key: 'futebol/brasileirao_2026_classificacao.parquet' },
  { folder: 'futebol/', name: 'brasileirao_2026_jogadores.parquet', key: 'futebol/brasileirao_2026_jogadores.parquet' },
  { folder: 'vendas/', name: 'analise_estoque.parquet', key: 'vendas/analise_estoque.parquet' }
];

function getDemoGovernanceState() {
  const now = new Date().toISOString();
  return {
    success: true,
    demoMode: true,
    storageMode: 'demo-sandbox',
    dynamoTable: 'demo_governanca (somente leitura)',
    htmlBucket: 'demo-bucket-html-publico',
    dashboards: [
      {
        bucket: 'demo-bucket-html-publico',
        pasta: 'brasileirao_2026_executivo_v1',
        dash: 'Brasileirão 2026 · Corrida 38 Rodadas (Escudos)',
        url: '/dash-brasileirao-2026.html',
        sourcePath: 's3://demo-lakehouse-aws/futebol/brasileirao_2026_evolucao_38_rodadas.parquet',
        requireAuth: false,
        createdAt: now,
        updatedAt: now
      },
      {
        bucket: 'demo-bucket-html-publico',
        pasta: 'vendas_ruptura_comercial_v2',
        dash: 'Painel Comercial — Vendas, Estoque & Ruptura',
        url: 'https://demo-bucket-html-publico.s3.amazonaws.com/dashboards/vendas_ruptura_comercial_v2/index.html',
        sourcePath: 's3://demo-lakehouse-aws/vendas/analise_estoque.parquet',
        requireAuth: true,
        createdAt: now,
        updatedAt: now
      }
    ],
    groups: [
      { nome: 'Diretoria', regra_rls: 'ALL', descricao: 'Visão completa (sem filtro RLS)', createdAt: now },
      { nome: 'Copa Libertadores', regra_rls: "zona = 'Copa Libertadores'", descricao: 'Filtra somente clubes da zona Libertadores', createdAt: now },
      { nome: 'Região Sudeste', regra_rls: "regiao = 'Sudeste'", descricao: 'Filtra somente registros da Região Sudeste', createdAt: now }
    ],
    users: [
      { email_usuario: 'diretoria@empresa-demo.com', nome: 'Ana Silva (Demo)', tipo_usuario: 'INTERNO', grupo: 'Diretoria', rls_regra: 'ALL', hasPassword: true, status: 'ATIVO', createdAt: now, updatedAt: now },
      { email_usuario: 'parceiro.externo@cliente-demo.com', nome: 'Carlos Externo (Demo)', tipo_usuario: 'EXTERNO', grupo: 'Copa Libertadores', rls_regra: "zona = 'Copa Libertadores'", hasPassword: false, status: 'ATIVO', createdAt: now, updatedAt: now }
    ],
    accesses: [
      {
        id: 'demo_acc_1',
        bucket: 'demo-bucket-html-publico',
        pasta: 'vendas_ruptura_comercial_v2',
        dash: 'Painel Comercial — Vendas, Estoque & Ruptura',
        email_usuario: 'parceiro.externo@cliente-demo.com',
        grupo: 'Copa Libertadores',
        token: 'dv_tok_demo_exemplo_7d',
        token_status: 'ATIVO',
        acesso_interno: false,
        expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
        createdAt: now
      }
    ],
    auditLogs: [
      { id: 'demo_log_1', pasta: 'brasileirao_2026_executivo_v1', dash: 'Dashboard Executivo — Brasileirão 2026', email_usuario: 'link-publico', acao: 'VISUALIZACAO_PUBLICA', timestamp: now },
      { id: 'demo_log_2', pasta: 'vendas_ruptura_comercial_v2', dash: 'Painel Comercial — Vendas, Estoque & Ruptura', email_usuario: 'diretoria@empresa-demo.com', acao: 'PORTAL_BI_LOGIN', timestamp: now }
    ]
  };
}

// Detect DuckDB CLI binary
function getDuckDBBinary() {
  const candidates = [
    '/usr/local/bin/duckdb',
    '/usr/bin/duckdb',
    'duckdb',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages', 'DuckDB.cli_Microsoft.Winget.Source_8wekyb3d8bbwe', 'duckdb.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'duckdb.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'duckdb.exe'),
    path.join(ROOT_DIR, 'duckdb.exe')
  ];
  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  return 'duckdb';
}
const DUCKDB_BIN = getDuckDBBinary();

// Execute DuckDB CLI query returning JSON (with S3 httpfs + Lambda session token support)
function runDuckDB(sql) {
  let initSql = '';
  const extDir = process.env.DUCKDB_EXTENSION_DIR || '';
  if (extDir) {
    initSql += `SET extension_directory='${extDir}';\n`;
  }
  const ak = process.env.AWS_ACCESS_KEY_ID || ENV.AWS_ACCESS_KEY_ID;
  const sk = process.env.AWS_SECRET_ACCESS_KEY || ENV.AWS_SECRET_ACCESS_KEY;
  const st = process.env.AWS_SESSION_TOKEN || ENV.AWS_SESSION_TOKEN || '';
  const reg = process.env.AWS_REGION || ENV.AWS_REGION || 'us-east-1';
  if (!DEMO_MODE && ak && sk) {
    initSql += `
      LOAD httpfs;
      SET s3_region='${reg}';
      SET s3_access_key_id='${ak}';
      SET s3_secret_access_key='${sk}';
      ${st ? `SET s3_session_token='${st}';` : ''}
    `;
  }
  const fullSql = initSql + sql;
  return new Promise((resolve, reject) => {
    execFile(DUCKDB_BIN, ['-json', '-c', fullSql], { maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      try {
        const json = stdout.trim() ? JSON.parse(stdout) : [];
        resolve(json);
      } catch (e) {
        resolve(stdout);
      }
    });
  });
}

// Table Read with Calculated Fields support
function getTableReadSql(sourcePath, calculatedFields = []) {
  const p = (sourcePath || 'data/vendas.parquet').replace(/\\/g, '/');
  let baseExpr = `read_parquet('${p}')`;
  if (p.endsWith('.csv') || p.endsWith('.txt') || p.endsWith('.tsv')) {
    baseExpr = `read_csv_auto('${p}')`;
  }
  if (!Array.isArray(calculatedFields) || calculatedFields.length === 0) {
    return baseExpr;
  }
  const validCalcs = calculatedFields.filter(cf => cf && cf.name && cf.formula);
  if (validCalcs.length === 0) return baseExpr;

  const calcSqls = validCalcs.map(cf => {
    return `(${cf.formula}) AS "${cf.name}"`;
  });
  return `(SELECT *, ${calcSqls.join(', ')} FROM ${baseExpr})`;
}

// Fetch S3 lakehouse objects via boto3
let cachedS3Sources = null;
let lastS3Fetch = 0;

// List accessible S3 buckets via boto3
function listS3Buckets() {
  return new Promise((resolve) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
      return resolve([ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse']);
    }

    const pyScript = `
import boto3, json, sys
try:
    s3 = boto3.client('s3', 
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${ENV.AWS_REGION || 'us-east-1'}'
    )
    res = s3.list_buckets()
    buckets = [b['Name'] for b in res.get('Buckets', [])]
    if not buckets and '${ENV.AWS_S3_BUCKET}':
        buckets = ['${ENV.AWS_S3_BUCKET}']
    print(json.dumps(buckets))
except Exception as e:
    fallback = ['${ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse'}']
    print(json.dumps(fallback))
`;
    execFile('python', ['-c', pyScript], { timeout: 15000 }, (err, stdout) => {
      if (err) return resolve([ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse']);
      try {
        const list = JSON.parse(stdout.trim());
        resolve(Array.isArray(list) && list.length > 0 ? list : [ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse']);
      } catch (e) {
        resolve([ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse']);
      }
    });
  });
}

// Interactive Browse S3 bucket by folder/prefix
function browseS3Lake(bucketName, prefix = '') {
  return new Promise((resolve) => {
    const bucket = bucketName || ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse';
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
      return resolve({
        success: false,
        error: 'Credenciais AWS S3 não configuradas no .env',
        bucket,
        prefix: '',
        breadcrumbs: [],
        folders: [],
        files: []
      });
    }

    const cleanPrefix = (prefix || '').trim();

    const pyScript = `
import boto3, json, sys
try:
    s3 = boto3.client('s3', 
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${ENV.AWS_REGION || 'us-east-1'}'
    )
    bucket = '${bucket}'
    prefix = '${cleanPrefix}'
    if prefix and not prefix.endswith('/'):
        prefix = prefix + '/'
        
    res = s3.list_objects_v2(Bucket=bucket, Prefix=prefix, Delimiter='/', MaxKeys=200)
    
    folders = []
    for p in res.get('CommonPrefixes', []):
        f_prefix = p['Prefix']
        f_name = f_prefix[len(prefix):].rstrip('/')
        if not f_name:
            continue
        is_curated = any(k in f_name.lower() for k in ['curated', 'output', 'enriquecid', 'gold', 'trusted', 'silver'])
        folders.append({
            'name': f_name,
            'prefix': f_prefix,
            'isCurated': is_curated
        })
        
    files = []
    for o in res.get('Contents', []):
        k = o['Key']
        if k == prefix or k.endswith('/'):
            continue
        ext = k.split('.')[-1].lower() if '.' in k else ''
        if ext in ['parquet', 'csv', 'txt', 'tsv', 'json']:
            file_name = k.split('/')[-1]
            is_curated = any(k in file_name.lower() for k in ['curated', 'enriquecid', 'gold', 'trusted', 'clean']) or any(k in prefix.lower() for k in ['output', 'curated', 'gold', 'trusted'])
            files.append({
                'name': file_name,
                'key': k,
                'path': f's3://{bucket}/{k}',
                'fullPath': f's3://{bucket}/{k}',
                'size': f"{round(o['Size'] / 1024, 1)} KB" if o['Size'] < 1024*1024 else f"{round(o['Size'] / (1024*1024), 2)} MB",
                'format': ext,
                'isParquet': ext == 'parquet',
                'isCurated': is_curated,
                'lastModified': o['LastModified'].strftime('%d/%m/%Y %H:%M')
            })
            
    breadcrumbs = [{'name': f's3://{bucket}', 'prefix': ''}]
    accum = ''
    parts = [p for p in prefix.split('/') if p]
    for part in parts:
        accum += part + '/'
        breadcrumbs.append({'name': part, 'prefix': accum})
        
    print(json.dumps({
        'success': True,
        'bucket': bucket,
        'prefix': prefix,
        'breadcrumbs': breadcrumbs,
        'folders': folders,
        'files': files
    }))
except Exception as e:
    print(json.dumps({
        'success': False,
        'error': str(e),
        'bucket': '${bucket}',
        'prefix': '${cleanPrefix}',
        'breadcrumbs': [{'name': 's3://${bucket}', 'prefix': ''}],
        'folders': [],
        'files': []
    }))
`;
    execFile('python', ['-c', pyScript], { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) {
        return resolve({
          success: false,
          error: stderr || stdout || err.message,
          bucket,
          prefix: cleanPrefix,
          breadcrumbs: [{ name: `s3://${bucket}`, prefix: '' }],
          folders: [],
          files: []
        });
      }
      try {
        const out = JSON.parse(stdout.trim());
        resolve(out);
      } catch (e) {
        resolve({
          success: false,
          error: stdout || e.message,
          bucket,
          prefix: cleanPrefix,
          breadcrumbs: [{ name: `s3://${bucket}`, prefix: '' }],
          folders: [],
          files: []
        });
      }
    });
  });
}

function getS3LakeSources() {
  return new Promise((resolve) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY || !ENV.AWS_S3_BUCKET) {
      return resolve([]);
    }
    const now = Date.now();
    if (cachedS3Sources && now - lastS3Fetch < 30000) {
      return resolve(cachedS3Sources);
    }

    const pyScript = `
import boto3, json, sys
try:
    s3 = boto3.client('s3', 
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${ENV.AWS_REGION || 'us-east-1'}'
    )
    bucket = '${ENV.AWS_S3_BUCKET}'
    res = s3.list_objects_v2(Bucket=bucket, MaxKeys=100)
    files = []
    for o in res.get('Contents', []):
        k = o['Key']
        ext = k.split('.')[-1].lower() if '.' in k else ''
        if ext in ['parquet', 'csv', 'txt', 'tsv']:
            files.append({
                'name': k.split('/')[-1] or k,
                'key': k,
                'path': f's3://{bucket}/{k}',
                'fullPath': f's3://{bucket}/{k}',
                'size': f"{round(o['Size'] / 1024, 1)} KB" if o['Size'] < 1024*1024 else f"{round(o['Size'] / (1024*1024), 2)} MB",
                'format': ext,
                'source': 'aws_s3_lake',
                'isParquet': ext == 'parquet',
                'isS3': True
            })
    print(json.dumps(files))
except Exception as e:
    print(json.dumps([]))
`;
    execFile('python', ['-c', pyScript], { timeout: 15000 }, (err, stdout) => {
      if (err) return resolve([]);
      try {
        cachedS3Sources = JSON.parse(stdout.trim());
        lastS3Fetch = Date.now();
        resolve(cachedS3Sources);
      } catch (e) {
        resolve([]);
      }
    });
  });
}

// Upload file to S3 via Python boto3
function uploadToS3(localFilePath, s3Key, targetBucket = null) {
  return new Promise((resolve, reject) => {
    const bucket = targetBucket || ENV.AWS_S3_BUCKET;
    if (!ENV.AWS_ACCESS_KEY_ID || !bucket) {
      return reject(new Error('Credenciais AWS S3 não configuradas'));
    }
    const safeLocal = localFilePath.replace(/\\/g, '/');
    const pyScript = `
import boto3, sys
try:
    s3 = boto3.client('s3', 
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${ENV.AWS_REGION || 'us-east-1'}'
    )
    s3.upload_file('${safeLocal}', '${bucket}', '${s3Key}')
    print("SUCCESS")
except Exception as e:
    print(f"ERROR: {e}")
    sys.exit(1)
`;
    execFile('python', ['-c', pyScript], { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || stdout || err.message));
      if (stdout.includes('SUCCESS')) {
        resolve(`s3://${bucket}/${s3Key}`);
      } else {
        reject(new Error(stdout));
      }
    });
  });
}

// Upload rendered HTML to S3 and return viewable URL (Public Website URL or Presigned HTTPS URL)
function publishHtmlToS3(localFilePath, s3Key, options = {}) {
  return new Promise((resolve, reject) => {
    const bucket = options.bucket || ENV.AWS_HTML_BUCKET || ENV.AWS_S3_BUCKET;
    const region = ENV.AWS_REGION || 'us-east-1';
    if (!ENV.AWS_ACCESS_KEY_ID || !bucket) {
      return reject(new Error('Credenciais AWS S3 não configuradas no .env'));
    }
    const safeLocal = localFilePath.replace(/\\/g, '/');
    const expiresSeconds = Number(options.expiresSeconds) || 604800; // 7 days max for SigV4

    const pyScript = `
import boto3, json, sys
try:
    s3 = boto3.client('s3',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    bucket = '${bucket}'
    key = '${s3Key}'
    s3.upload_file(
        '${safeLocal}',
        bucket,
        key,
        ExtraArgs={
            'ContentType': 'text/html; charset=utf-8',
            'ContentDisposition': 'inline',
            'CacheControl': 'no-cache'
        }
    )

    is_public_website = False
    website_url = None
    try:
        web = s3.get_bucket_website(Bucket=bucket)
        pab = s3.get_public_access_block(Bucket=bucket).get('PublicAccessBlockConfiguration', {})
        if web and not pab.get('BlockPublicPolicy', True):
            is_public_website = True
            if '${region}' == 'us-east-1':
                website_url = f"http://{bucket}.s3-website-us-east-1.amazonaws.com/{key}"
            else:
                website_url = f"http://{bucket}.s3-website.{region}.amazonaws.com/{key}"
    except Exception:
        pass

    presigned_url = s3.generate_presigned_url(
        'get_object',
        Params={
            'Bucket': bucket,
            'Key': key,
            'ResponseContentType': 'text/html; charset=utf-8',
            'ResponseContentDisposition': 'inline'
        },
        ExpiresIn=${expiresSeconds}
    )

    print(json.dumps({
        'success': True,
        'bucket': bucket,
        'key': key,
        's3Uri': f's3://{bucket}/{key}',
        'isPublicWebsite': is_public_website,
        'websiteUrl': website_url,
        'presignedUrl': presigned_url,
        'url': website_url or presigned_url
    }))
except Exception as e:
    print(json.dumps({'success': False, 'error': str(e)}))
    sys.exit(1)
`;
    execFile('python', ['-c', pyScript], { timeout: 25000 }, (err, stdout, stderr) => {
      try {
        const parsed = JSON.parse((stdout || '').trim());
        if (parsed.success) return resolve(parsed);
        return reject(new Error(parsed.error || stderr || err?.message));
      } catch {
        return reject(new Error(stderr || stdout || err?.message || 'Falha ao publicar HTML no S3'));
      }
    });
  });
}

// Configure or create a dedicated S3 bucket for HTML hosting
function setupHtmlHostingBucket(desiredBucketName = '') {
  return new Promise((resolve, reject) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
      return reject(new Error('Credenciais AWS S3 não configuradas no .env'));
    }
    const region = ENV.AWS_REGION || 'us-east-1';
    const fallbackBucket = ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse';

    const pyScript = `
import boto3, json, sys
try:
    s3 = boto3.client('s3',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    sts = boto3.client('sts',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    account_id = sts.get_caller_identity()['Account']
    bucket = '${desiredBucketName}'.strip() or f"dv-dash-html-{account_id}"
    region = '${region}'

    existing = [b['Name'] for b in s3.list_buckets().get('Buckets', [])]
    if bucket not in existing:
        if region == 'us-east-1':
            s3.create_bucket(Bucket=bucket)
        else:
            s3.create_bucket(Bucket=bucket, CreateBucketConfiguration={'LocationConstraint': region})

    public_configured = False
    public_note = ''
    try:
        s3.put_public_access_block(
            Bucket=bucket,
            PublicAccessBlockConfiguration={
                'BlockPublicAcls': False,
                'IgnorePublicAcls': False,
                'BlockPublicPolicy': False,
                'RestrictPublicBuckets': False
            }
        )
        s3.put_bucket_website(
            Bucket=bucket,
            WebsiteConfiguration={
                'IndexDocument': {'Suffix': 'index.html'},
                'ErrorDocument': {'Key': 'error.html'}
            }
        )
        policy = {
            'Version': '2012-10-17',
            'Statement': [{
                'Sid': 'PublicReadGetObject',
                'Effect': 'Allow',
                'Principal': '*',
                'Action': 's3:GetObject',
                'Resource': f'arn:aws:s3:::{bucket}/*'
            }]
        }
        s3.put_bucket_policy(Bucket=bucket, Policy=json.dumps(policy))
        s3.put_bucket_cors(
            Bucket=bucket,
            CORSConfiguration={
                'CORSRules': [{
                    'AllowedHeaders': ['*'],
                    'AllowedMethods': ['GET', 'HEAD'],
                    'AllowedOrigins': ['*'],
                    'MaxAgeSeconds': 3000
                }]
            }
        )
        public_configured = True
        public_note = f'Bucket {bucket} configurado com Static Website Hosting público.'
    except Exception as pub_err:
        public_note = f'Bucket criado/verificado ({bucket}), porém acesso público foi bloqueado pela conta AWS ({pub_err}). URLs assinadas (Presigned HTTPS) funcionarão normalmente!'

    website_endpoint = f"http://{bucket}.s3-website-us-east-1.amazonaws.com" if region == 'us-east-1' else f"http://{bucket}.s3-website.{region}.amazonaws.com"
    print(json.dumps({
        'success': True,
        'bucket': bucket,
        'publicConfigured': public_configured,
        'websiteEndpoint': website_endpoint if public_configured else None,
        'note': public_note
    }))
except Exception as e:
    print(json.dumps({'success': False, 'error': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 30000 }, (err, stdout, stderr) => {
      try {
        const parsed = JSON.parse((stdout || '').trim());
        if (parsed.success) {
          ENV.AWS_HTML_BUCKET = parsed.bucket;
          return resolve(parsed);
        }
        return reject(new Error(parsed.error || stderr || err?.message));
      } catch {
        return reject(new Error(stderr || stdout || err?.message || 'Erro ao configurar bucket HTML'));
      }
    });
  });
}

// Publish full S3 Dashboard Bundle (index.html + dash-runtime.js + data.json + fonte.parquet + access.json)
function publishDashboardBundleToS3({ htmlContent, runtimeJs, dataJson, sourcePath, folderName, accessManifest, targetBucket }) {
  return new Promise(async (resolve, reject) => {
    try {
      if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
        return reject(new Error('Credenciais AWS S3 não configuradas no .env'));
      }
      let bucket = targetBucket || ENV.AWS_HTML_BUCKET;
      if (!bucket) {
        const setup = await setupHtmlHostingBucket('');
        bucket = setup.bucket;
      }

      const safeFolder = String(folderName || `dash_${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const region = ENV.AWS_REGION || 'us-east-1';
      const prefix = `dashboards/${safeFolder}`;
      const tempDir = path.join(GENERATED_DIR, `_bundle_${safeFolder}_${Date.now()}`);
      if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

      const htmlPath = path.join(tempDir, 'index.html').replace(/\\/g, '/');
      const jsPath = path.join(tempDir, 'dash-runtime.js').replace(/\\/g, '/');
      const jsonPath = path.join(tempDir, 'data.json').replace(/\\/g, '/');
      const accessPath = path.join(tempDir, 'access.json').replace(/\\/g, '/');

      fs.writeFileSync(htmlPath, htmlContent, 'utf8');
      fs.writeFileSync(jsPath, runtimeJs || '// DV Dash Runtime\n', 'utf8');
      fs.writeFileSync(jsonPath, JSON.stringify(dataJson || {}, null, 2), 'utf8');
      fs.writeFileSync(accessPath, JSON.stringify(accessManifest || { requireAuth: false, entries: [] }, null, 2), 'utf8');

      const normSrc = (sourcePath || '').replace(/\\/g, '/');
      const isS3Src = normSrc.startsWith('s3://');
      const localParquet = (!isS3Src && fs.existsSync(normSrc) && normSrc.endsWith('.parquet')) ? normSrc : '';

      const pyScript = `
import boto3, json, sys
try:
    s3 = boto3.client('s3',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    bucket = '${bucket}'
    prefix = '${prefix}'
    uploaded = []

    s3.upload_file('${htmlPath}', bucket, f'{prefix}/index.html', ExtraArgs={'ContentType': 'text/html; charset=utf-8', 'ContentDisposition': 'inline', 'CacheControl': 'no-cache, no-store'})
    uploaded.append('index.html')

    s3.upload_file('${jsPath}', bucket, f'{prefix}/dash-runtime.js', ExtraArgs={'ContentType': 'application/javascript; charset=utf-8', 'CacheControl': 'no-cache'})
    uploaded.append('dash-runtime.js')

    s3.upload_file('${jsonPath}', bucket, f'{prefix}/data.json', ExtraArgs={'ContentType': 'application/json; charset=utf-8', 'CacheControl': 'no-cache'})
    uploaded.append('data.json')

    s3.upload_file('${accessPath}', bucket, f'{prefix}/access.json', ExtraArgs={'ContentType': 'application/json; charset=utf-8', 'CacheControl': 'no-cache, no-store'})
    uploaded.append('access.json')

    src_path = '${normSrc}'
    local_pq = '${localParquet}'
    if src_path.startswith('s3://'):
        parts = src_path[5:].split('/', 1)
        if len(parts) == 2:
            try:
                s3.copy_object(Bucket=bucket, Key=f'{prefix}/fonte.parquet', CopySource={'Bucket': parts[0], 'Key': parts[1]})
                uploaded.append('fonte.parquet')
            except Exception:
                pass
    elif local_pq:
        try:
            s3.upload_file(local_pq, bucket, f'{prefix}/fonte.parquet')
            uploaded.append('fonte.parquet')
        except Exception:
            pass

    is_public_website = False
    website_url = None
    https_url = f"https://{bucket}.s3.amazonaws.com/{prefix}/index.html"
    try:
        web = s3.get_bucket_website(Bucket=bucket)
        pab = s3.get_public_access_block(Bucket=bucket).get('PublicAccessBlockConfiguration', {})
        if web and not pab.get('BlockPublicPolicy', True):
            is_public_website = True
            if '${region}' == 'us-east-1':
                website_url = f"http://{bucket}.s3-website-us-east-1.amazonaws.com/{prefix}/index.html"
            else:
                website_url = f"http://{bucket}.s3-website.{region}.amazonaws.com/{prefix}/index.html"
    except Exception:
        pass

    presigned_url = s3.generate_presigned_url(
        'get_object',
        Params={
            'Bucket': bucket,
            'Key': f'{prefix}/index.html',
            'ResponseContentType': 'text/html; charset=utf-8',
            'ResponseContentDisposition': 'inline'
        },
        ExpiresIn=604800
    )

    print(json.dumps({
        'success': True,
        'bucket': bucket,
        'pasta': '${safeFolder}',
        'prefix': prefix,
        'files': uploaded,
        'isPublicWebsite': is_public_website,
        'httpsUrl': https_url,
        'websiteUrl': website_url,
        'presignedUrl': presigned_url,
        'url': https_url if is_public_website else presigned_url
    }))
except Exception as e:
    print(json.dumps({'success': False, 'error': str(e)}))
`;
      execFile('python', ['-c', pyScript], { timeout: 35000 }, (err, stdout, stderr) => {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
        try {
          const parsed = JSON.parse((stdout || '').trim());
          if (parsed.success) return resolve(parsed);
          return reject(new Error(parsed.error || stderr || err?.message));
        } catch {
          return reject(new Error(stderr || stdout || err?.message || 'Erro ao publicar pacote no S3'));
        }
      });
    } catch (e) {
      reject(e);
    }
  });
}

function normalizeSourcePath(rawPath) {
  if (DEMO_MODE) {
    const base = path.basename(String(rawPath || 'brasileirao_2026_classificacao.parquet')).replace(/[^a-zA-Z0-9._-]/g, '');
    const allowed = DEMO_VIRTUAL_FILES.map(f => f.name);
    const chosen = allowed.includes(base) ? base : 'brasileirao_2026_classificacao.parquet';
    return path.join(DEMO_DATA_DIR, chosen).replace(/\\/g, '/');
  }
  let p = (rawPath || 's3://dsr-flowlake-lakehouse/vendas/analise_estoque.parquet').replace(/\\/g, '/');
  if (!p.startsWith('s3://') && !path.isAbsolute(p) && !p.startsWith('http')) {
    p = path.join(ROOT_DIR, p).replace(/\\/g, '/');
  }
  return p;
}

function formatMetricValue(val, formatType = 'number') {
  if (val === null || val === undefined || isNaN(Number(val))) return '0';
  const num = Number(val);
  if (formatType === 'currency') {
    return 'R$ ' + num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (formatType === 'percent') {
    return num.toFixed(1) + '%';
  }
  if (Math.abs(num) >= 1000000) return (num / 1000000).toFixed(2) + 'M';
  if (Math.abs(num) >= 1000) return (num / 1000).toFixed(1) + 'k';
  return num.toLocaleString('pt-BR');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.parquet': 'application/vnd.apache.parquet',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJSON(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range'
  });
  res.end(JSON.stringify(data));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
      if (body.length > 50 * 1024 * 1024) {
        reject(new Error('Payload muito grande (>50MB)'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        resolve({ raw: body });
      }
    });
    req.on('error', reject);
  });
}

const CHARTJS_ALLOWED_TYPES = ['bar', 'horizontal_bar', 'line', 'area', 'doughnut', 'pie', 'radar', 'polarArea', 'scatter'];
const CHART_PALETTE = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#14b8a6', '#f97316', '#64748b'];

function sanitizeCol(col) {
  return String(col || '').replace(/"/g, '').trim();
}

function buildFilterWhereClause(filters, extraConditions = []) {
  const parts = [...extraConditions.filter(Boolean)];
  if (filters && typeof filters === 'object') {
    const entries = Array.isArray(filters)
      ? filters.map(f => [f.field, f.value])
      : Object.entries(filters);
    for (const [rawCol, val] of entries) {
      const col = sanitizeCol(rawCol);
      if (!col || val === undefined || val === null || val === '' || val === 'ALL') continue;
      if (Array.isArray(val)) {
        const cleanVals = val.filter(v => v !== '' && v !== null && v !== 'ALL');
        if (cleanVals.length > 0) {
          const inList = cleanVals.map(v => `'${String(v).replace(/'/g, "''")}'`).join(', ');
          parts.push(`CAST("${col}" AS VARCHAR) IN (${inList})`);
        }
      } else {
        const esc = String(val).replace(/'/g, "''");
        parts.push(`CAST("${col}" AS VARCHAR) = '${esc}'`);
      }
    }
  }
  return parts.length > 0 ? `WHERE ${parts.join(' AND ')}` : '';
}

// Dynamic compact schema + metadata extraction (NO full table dump sent to LLM)
async function extractMetadataSchema(sourcePath, calculatedFields = []) {
  const normPath = normalizeSourcePath(sourcePath);
  const tableExpr = getTableReadSql(normPath, calculatedFields);
  const schemaRows = await runDuckDB(`DESCRIBE SELECT * FROM ${tableExpr};`);
  const cols = Array.isArray(schemaRows) ? schemaRows : [];

  const dimensions = [];
  const measures = [];
  const dates = [];
  const profileSelects = [];

  cols.forEach((col, idx) => {
    const name = col.column_name;
    const safeName = sanitizeCol(name);
    const type = (col.column_type || '').toUpperCase();
    const isNum = ['BIGINT', 'INTEGER', 'SMALLINT', 'TINYINT', 'DOUBLE', 'FLOAT', 'DECIMAL', 'HUGEINT'].some(t => type.includes(t));
    const isDt = ['DATE', 'TIMESTAMP', 'TIME'].some(t => type.includes(t)) ||
      ['date', 'data', 'dt_', 'hora', 'created_at', 'mes'].some(k => name.toLowerCase().includes(k));

    if (isDt) {
      dates.push({ name, type, role: 'date', label: `📅 ${name}` });
      dimensions.push({ name, type, role: 'date', label: `📅 ${name}` });
      profileSelects.push(`MIN(CAST("${safeName}" AS VARCHAR)) AS "min_${idx}"`, `MAX(CAST("${safeName}" AS VARCHAR)) AS "max_${idx}"`, `COUNT(DISTINCT "${safeName}") AS "dist_${idx}"`);
    } else if (isNum) {
      const isId = name.toLowerCase().endsWith('_id') || name.toLowerCase().startsWith('id_') || name.toLowerCase() === 'id';
      if (isId) {
        dimensions.push({ name, type, role: 'id', label: `🆔 ${name}` });
        profileSelects.push(`COUNT(DISTINCT "${safeName}") AS "dist_${idx}"`);
      } else {
        measures.push({ name, type, role: 'measure', label: `🔢 ${name}` });
        profileSelects.push(`ROUND(MIN(TRY_CAST("${safeName}" AS DOUBLE)), 2) AS "min_${idx}"`, `ROUND(MAX(TRY_CAST("${safeName}" AS DOUBLE)), 2) AS "max_${idx}"`, `ROUND(AVG(TRY_CAST("${safeName}" AS DOUBLE)), 2) AS "avg_${idx}"`);
      }
    } else {
      dimensions.push({ name, type, role: 'text', label: `🔤 ${name}` });
      profileSelects.push(`COUNT(DISTINCT "${safeName}") AS "dist_${idx}"`, `LIST(DISTINCT CAST("${safeName}" AS VARCHAR))[1:5] AS "smp_${idx}"`);
    }
  });

  let sampleRows = [];
  let totalRows = 0;
  let profileRow = {};

  try {
    sampleRows = await runDuckDB(`SELECT * FROM ${tableExpr} LIMIT 5;`);
  } catch (e) {}

  try {
    const countRes = await runDuckDB(`SELECT count(*) as cnt FROM ${tableExpr};`);
    if (countRes && countRes[0]) totalRows = Number(countRes[0].cnt) || 0;
  } catch (e) {}

  if (profileSelects.length > 0) {
    try {
      const profSql = `WITH s AS (SELECT * FROM ${tableExpr} LIMIT 5000) SELECT ${profileSelects.join(', ')} FROM s;`;
      const profRes = await runDuckDB(profSql);
      if (Array.isArray(profRes) && profRes[0]) profileRow = profRes[0];
    } catch (e) {}
  }

  const aiColumns = cols.map((col, idx) => {
    const name = col.column_name;
    const type = (col.column_type || '').toUpperCase();
    const isDate = dates.some(d => d.name === name);
    const isMeasure = measures.some(m => m.name === name);
    const role = isDate ? 'date' : (isMeasure ? 'measure' : (dimensions.find(d => d.name === name)?.role || 'dimension'));
    const entry = { name, type, role };
    if (profileRow[`dist_${idx}`] !== undefined) entry.distinctSampleCount = profileRow[`dist_${idx}`];
    if (profileRow[`min_${idx}`] !== undefined && profileRow[`min_${idx}`] !== null) entry.min = profileRow[`min_${idx}`];
    if (profileRow[`max_${idx}`] !== undefined && profileRow[`max_${idx}`] !== null) entry.max = profileRow[`max_${idx}`];
    if (profileRow[`avg_${idx}`] !== undefined && profileRow[`avg_${idx}`] !== null) entry.avg = profileRow[`avg_${idx}`];
    if (Array.isArray(profileRow[`smp_${idx}`])) entry.samples = profileRow[`smp_${idx}`].filter(v => v !== null && v !== '');
    return entry;
  });

  const aiMetadata = {
    officialSource: sourcePath,
    normalizedSource: normPath,
    totalRows,
    calculatedFields: (calculatedFields || []).map(cf => ({ name: cf.name, formula: cf.formula })),
    columns: aiColumns
  };

  const preparedContextPrompt = `Você é um Engenheiro de BI & Dashboards HTML especialista em Chart.js v4.
CONTEXTO PRÉ-MAPEADO DA FONTE OFICIAL:
- Caminho oficial da fonte (Parquet/Lakehouse): "${sourcePath}"
- Total de registros: ${totalRows}
- Metadados / Schema exato (use EXCLUSIVAMENTE estas colunas, sem ler o arquivo inteiro e sem inventar campos):
${JSON.stringify(aiMetadata, null, 2)}

REGRAS OBRIGATÓRIAS:
1. Todos os gráficos DEVEM usar exclusivamente Chart.js v4 (${CHARTJS_ALLOWED_TYPES.join(', ')}).
2. Aponte referências de origem no HTML para "{{OFFICIAL_SOURCE}}" (que será vinculado dinamicamente à fonte oficial "${sourcePath}").
3. Nunca invente números fixos; utilize os atributos de vínculo (data-dv-kpi, canvas id="dv_chart_N", data-dv-filters, data-dv-table) e declare as queries no JSON de retorno para o motor DuckDB preencher com os dados reais da fonte oficial.`;

  return {
    sourcePath: normPath,
    officialSource: sourcePath,
    columns: cols,
    dimensions,
    measures,
    dates,
    sampleRows: Array.isArray(sampleRows) ? sampleRows : [],
    totalRows,
    aiMetadata,
    preparedContextPrompt
  };
}

function isTransientLlmError(msg = '') {
  const m = String(msg).toLowerCase();
  return ['high demand', 'overloaded', 'unavailable', 'try again later', 'rate limit', '429', '503', '504', 'resource exhausted'].some(k => m.includes(k));
}

async function listAvailableModelsForProvider({ provider = 'openai', apiKey, baseUrl }) {
  if (!apiKey || !String(apiKey).trim()) {
    throw new Error('Informe a API Key primeiro.');
  }
  const cleanKey = String(apiKey).trim();
  const prov = String(provider || 'openai').toLowerCase();

  if (prov === 'gemini') {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}`);
    const json = await resp.json();
    if (!resp.ok || json.error) throw new Error(json.error?.message || `HTTP ${resp.status}`);
    return (json.models || [])
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }
  if (prov === 'anthropic') {
    return ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest'];
  }
  const rootUrl = prov === 'openai_compatible' && baseUrl
    ? String(baseUrl).trim().replace(/\/$/, '')
    : 'https://api.openai.com/v1';
  const resp = await fetch(`${rootUrl}/models`, {
    headers: { 'Authorization': `Bearer ${cleanKey}` }
  });
  const json = await resp.json();
  if (!resp.ok || json.error) throw new Error(json.error?.message || `HTTP ${resp.status}`);
  return (json.data || []).map(m => m.id).filter(Boolean).slice(0, 60);
}

function extractFirstJsonObject(rawText) {
  let cleaned = String(rawText || '').trim();
  // Remove markdown code fences if present
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {}

  // Find the first balanced { ... } JSON object
  const start = cleaned.indexOf('{');
  if (start === -1) {
    throw new Error('O modelo não retornou JSON válido. Resposta: ' + cleaned.slice(0, 220));
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        return JSON.parse(candidate);
      }
    }
  }
  throw new Error('JSON incompleto na resposta do modelo: ' + cleaned.slice(start, start + 220));
}

async function invokeSingleLLMOnce({ prov, model, cleanKey, baseUrl, systemPrompt, userPrompt, expectJson }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    if (prov === 'gemini') {
      const geminiModel = String(model).replace(/^models\//i, '');
      const isGemma = geminiModel.toLowerCase().startsWith('gemma');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const payload = isGemma
        ? {
            contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
            generationConfig: { temperature: 0.2 }
          }
        : {
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: {
              temperature: 0.2,
              ...(expectJson ? { responseMimeType: 'application/json' } : {})
            }
          };
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const json = await resp.json();
      if (!resp.ok || json.error) {
        throw new Error(json.error?.message || `Gemini HTTP ${resp.status}`);
      }
      const parts = json.candidates?.[0]?.content?.parts || [];
      const nonThought = parts.filter(p => !p.thought).map(p => p.text || '').join('');
      return nonThought || parts.map(p => p.text || '').join('');
    }
    if (prov === 'anthropic') {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cleanKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          temperature: 0.2,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }]
        }),
        signal: controller.signal
      });
      const json = await resp.json();
      if (!resp.ok || json.error) {
        throw new Error(json.error?.message || `Anthropic HTTP ${resp.status}`);
      }
      return (json.content || []).map(c => c.text || '').join('');
    }
    const rootUrl = prov === 'openai_compatible' && baseUrl
      ? String(baseUrl).trim().replace(/\/$/, '')
      : 'https://api.openai.com/v1';
    const url = rootUrl.endsWith('/chat/completions') ? rootUrl : `${rootUrl}/chat/completions`;
    const payload = {
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
    if (expectJson && prov === 'openai') {
      payload.response_format = { type: 'json_object' };
    }
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cleanKey}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error?.message || `LLM HTTP ${resp.status}`);
    }
    return json.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

// Multi-provider User LLM Router (OpenAI, Gemini, Anthropic, OpenAI-Compatible) with Retry & Gemini Fallback
async function callUserLLM({ provider = 'openai', model, apiKey, baseUrl, systemPrompt, userPrompt, expectJson = true }) {
  if (!apiKey || !String(apiKey).trim()) {
    throw new Error('API Key não informada. Configure o Modelo e a API Key antes de chamar a IA.');
  }
  const cleanKey = String(apiKey).trim();
  const cleanModel = String(model || '').trim();
  if (!cleanModel) {
    throw new Error('Nome do modelo não informado.');
  }

  const prov = String(provider || 'openai').toLowerCase();
  const startMs = Date.now();
  let rawText = '';
  let modelUsed = cleanModel;

  // Build candidate models (for Gemini, include lightweight/alternate fallbacks if primary is experiencing high demand)
  const candidates = [cleanModel];
  if (prov === 'gemini') {
    const base = cleanModel.replace(/^models\//i, '');
    ['gemini-3-flash-preview', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-pro'].forEach(alt => {
      if (alt !== base && !candidates.includes(alt)) candidates.push(alt);
    });
  }

  let lastErr = null;
  for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
    const targetModel = candidates[cIdx];
    const maxAttempts = cIdx === 0 ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        rawText = await invokeSingleLLMOnce({ prov, model: targetModel, cleanKey, baseUrl, systemPrompt, userPrompt, expectJson });
        modelUsed = targetModel;
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!isTransientLlmError(err.message)) {
          // Non-transient error (e.g. invalid API key): fail immediately
          throw err;
        }
        if (attempt < maxAttempts) {
          await new Promise(r => setTimeout(r, 900 * attempt));
        }
      }
    }
    if (!lastErr) break;
  }

  if (lastErr) throw lastErr;

  const latencyMs = Date.now() - startMs;
  if (!expectJson) return { text: rawText, latencyMs, modelUsed };

  return { data: extractFirstJsonObject(rawText), rawText, latencyMs, modelUsed };
}

// Shared Query Executors (with global Dashboard Filters support)
async function executeKpiQuery(tableExpr, kpiCfg, filters = null) {
  const field = sanitizeCol(kpiCfg.field || 'qt_venda');
  const agg = (kpiCfg.agg || 'SUM').toUpperCase();
  const isRupture = kpiCfg.isRupture === true;
  const ruptureType = kpiCfg.ruptureType || 'stock_zero';
  const customRule = (kpiCfg.customRule || '').trim();
  const alertCol = sanitizeCol(kpiCfg.alertCol || 'alerta_estoque');
  const salesCol = sanitizeCol(kpiCfg.salesCol || 'qt_venda');
  const stockCol = sanitizeCol(kpiCfg.stockCol || field || 'estoque_saldo');
  const format = kpiCfg.format || 'number';
  const whereClause = buildFilterWhereClause(filters);

  let sql = '';
  if (isRupture) {
    let condition = `COALESCE(TRY_CAST("${stockCol}" AS DOUBLE), 0) <= 0`;
    if (ruptureType === 'alert_text' && alertCol) {
      condition = `LOWER(CAST("${alertCol}" AS VARCHAR)) LIKE '%abaixo%' OR LOWER(CAST("${alertCol}" AS VARCHAR)) LIKE '%crítico%' OR LOWER(CAST("${alertCol}" AS VARCHAR)) LIKE '%critico%' OR LOWER(CAST("${alertCol}" AS VARCHAR)) LIKE '%ruptura%' OR LOWER(CAST("${alertCol}" AS VARCHAR)) LIKE '%urgente%'`;
    } else if (ruptureType === 'sales_gt_stock' && salesCol && stockCol) {
      condition = `COALESCE(TRY_CAST("${salesCol}" AS DOUBLE), 0) > COALESCE(TRY_CAST("${stockCol}" AS DOUBLE), 0)`;
    } else if (ruptureType === 'custom' && customRule) {
      condition = customRule;
    }

    sql = `
      SELECT 
        SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END) AS val,
        COUNT(*) AS total_rows,
        ROUND(100.0 * SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1) AS rate
      FROM ${tableExpr}
      ${whereClause};
    `;
  } else {
    const expr = agg === 'COUNT' ? `COUNT("${field}")` : `${agg}(TRY_CAST("${field}" AS DOUBLE))`;
    sql = `
      SELECT 
        ROUND(COALESCE(${expr}, 0), 2) AS val,
        COUNT(*) AS total_rows
      FROM ${tableExpr}
      ${whereClause};
    `;
  }

  try {
    const resRows = await runDuckDB(sql);
    const row = (resRows && resRows[0]) ? resRows[0] : { val: 0, total_rows: 0 };
    const rawVal = row.val !== null ? row.val : 0;
    const formattedVal = isRupture ? Number(rawVal).toLocaleString('pt-BR') : formatMetricValue(rawVal, format);
    return {
      success: true,
      rawVal,
      formattedVal,
      totalRows: row.total_rows || 0,
      rate: row.rate ? row.rate + '%' : null,
      sql: sql.trim()
    };
  } catch (dbErr) {
    return { success: false, error: dbErr.message, rawVal: 0, formattedVal: '0', sql: sql.trim() };
  }
}

async function executeChartQuery(tableExpr, chartCfg, filters = null) {
  const xDim = sanitizeCol(chartCfg.xDim || 'ds_prod');
  const yMetric = sanitizeCol(chartCfg.yMetric || 'qt_venda');
  const yMetric2 = chartCfg.yMetric2 ? sanitizeCol(chartCfg.yMetric2) : null;
  const agg = (chartCfg.agg || 'SUM').toUpperCase();
  const limit = Math.min(Math.max(parseInt(chartCfg.limit) || 10, 1), 100);
  const chartType = CHARTJS_ALLOWED_TYPES.includes(chartCfg.chartType || chartCfg.type)
    ? (chartCfg.chartType || chartCfg.type)
    : 'bar';
  const isDate = chartCfg.isDate === true;

  let xExpr = `CAST("${xDim}" AS VARCHAR)`;
  if (isDate) {
    xExpr = `SUBSTR(CAST("${xDim}" AS VARCHAR), 1, 7)`;
  }

  const selectParts = [
    `${xExpr} AS label`,
    `ROUND(COALESCE(${agg}(TRY_CAST("${yMetric}" AS DOUBLE)), 0), 2) AS val1`
  ];
  if (yMetric2) {
    selectParts.push(`ROUND(COALESCE(${agg}(TRY_CAST("${yMetric2}" AS DOUBLE)), 0), 2) AS val2`);
  }

  const orderBy = isDate ? `ORDER BY label ASC` : `ORDER BY val1 DESC`;
  const baseCond = isDate ? `"${xDim}" IS NOT NULL AND CAST("${xDim}" AS VARCHAR) != ''` : `"${xDim}" IS NOT NULL`;
  const whereClause = buildFilterWhereClause(filters, [baseCond]);

  const sql = `
    SELECT 
      ${selectParts.join(',\n      ')}
    FROM ${tableExpr}
    ${whereClause}
    GROUP BY label
    ${orderBy}
    LIMIT ${limit};
  `;

  try {
    const rows = await runDuckDB(sql);
    const validRows = Array.isArray(rows) ? rows : [];
    const labels = validRows.map(r => {
      const str = String(r.label || '-');
      return str.length > 22 ? str.substring(0, 22) + '...' : str;
    });

    const isRadial = ['doughnut', 'pie', 'radar', 'polarArea'].includes(chartType);
    const isLineOrArea = ['line', 'area'].includes(chartType);
    const isScatter = chartType === 'scatter';

    const datasets = [
      {
        label: `${yMetric} (${agg})`,
        data: isScatter ? validRows.map((r, i) => ({ x: i + 1, y: r.val1 })) : validRows.map(r => r.val1),
        backgroundColor: isRadial
          ? CHART_PALETTE
          : (chartType === 'area' ? 'rgba(59, 130, 246, 0.25)' : '#3b82f6'),
        borderColor: isLineOrArea || isScatter ? '#3b82f6' : 'transparent',
        tension: 0.35,
        fill: chartType === 'area',
        pointRadius: isScatter ? 5 : undefined
      }
    ];

    if (yMetric2 && !isRadial) {
      datasets.push({
        label: `${yMetric2} (${agg})`,
        data: isScatter ? validRows.map((r, i) => ({ x: i + 1, y: r.val2 })) : validRows.map(r => r.val2),
        backgroundColor: chartType === 'area' ? 'rgba(16, 185, 129, 0.25)' : '#10b981',
        borderColor: isLineOrArea || isScatter ? '#10b981' : 'transparent',
        tension: 0.35,
        fill: chartType === 'area',
        pointRadius: isScatter ? 5 : undefined
      });
    }

    return { success: true, chartData: { labels, datasets }, sql: sql.trim() };
  } catch (err) {
    return {
      success: false,
      error: err.message,
      chartData: { labels: ['Erro de Consulta'], datasets: [{ label: 'Vazio', data: [0] }] },
      sql: sql.trim()
    };
  }
}

async function executeTableQuery(tableExpr, tableCfg, filters = null) {
  const columns = (Array.isArray(tableCfg.columns) && tableCfg.columns.length > 0 ? tableCfg.columns : ['id_prod', 'ds_prod', 'qt_venda', 'estoque_saldo']).map(sanitizeCol);
  const limit = Math.min(Math.max(parseInt(tableCfg.limit) || 50, 1), 500);
  const sortCol = sanitizeCol(tableCfg.sortCol || columns[0]);
  const sortDir = tableCfg.sortDir === 'ASC' ? 'ASC' : 'DESC';
  const ruptureCol = sanitizeCol(tableCfg.ruptureCol || 'estoque_saldo');
  const whereClause = buildFilterWhereClause(filters);

  const safeCols = columns.map(c => `"${c}"`).join(', ');
  const sql = `
    SELECT 
      ${safeCols},
      (CASE WHEN COALESCE(TRY_CAST("${ruptureCol}" AS DOUBLE), 0) <= 0 THEN 1 ELSE 0 END) AS is_rupture
    FROM ${tableExpr}
    ${whereClause}
    ORDER BY "${sortCol}" ${sortDir}
    LIMIT ${limit};
  `;

  try {
    const rows = await runDuckDB(sql);
    return { success: true, columns, rows: Array.isArray(rows) ? rows : [], sql: sql.trim() };
  } catch (err) {
    return { success: false, error: err.message, columns, rows: [], sql: sql.trim() };
  }
}

// =========================================================================
// GOVERNANCE STORE (DynamoDB-Ready Schema + S3 Lakehouse Mirror), CRYPTO GATE & EMAIL
// =========================================================================
const GOVERNANCE_LOCAL_FILE = path.join(DATA_DIR, 'governanca_dashboards.json');
const GOVERNANCE_S3_KEY = '_governanca/governanca_dashboards.json';
const DYNAMO_TABLE_NAME = 'dv_dash_governanca';

function sha256HexNode(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function streamXorEncryptBase64(plainText, keyHex) {
  const plainBuf = Buffer.from(String(plainText), 'utf8');
  const out = Buffer.allocUnsafe(plainBuf.length);
  let offset = 0;
  let counter = 0;
  while (offset < plainBuf.length) {
    const block = crypto.createHash('sha256').update(`${keyHex}:${counter}`, 'utf8').digest();
    const len = Math.min(32, plainBuf.length - offset);
    for (let i = 0; i < len; i++) {
      out[offset + i] = plainBuf[offset + i] ^ block[i];
    }
    offset += len;
    counter++;
  }
  return out.toString('base64');
}

function computeTokenStatus(record) {
  if (!record) return 'REVOGADO';
  if (record.token_status === 'REVOGADO') return 'REVOGADO';
  const expMs = Date.parse(record.expiracao_token || '');
  if (!isNaN(expMs) && Date.now() > expMs) return 'EXPIRADO';
  return 'ATIVO';
}

function hashPasswordIterated(password, existingSalt = null, rounds = 2000) {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  let cur = `${salt}:${String(password || '')}`;
  for (let i = 0; i < rounds; i++) {
    cur = crypto.createHash('sha256').update(`${cur}:${i}`).digest('hex');
  }
  return `sha256_iter$${rounds}$${salt}$${cur}`;
}

function verifyPasswordIterated(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'sha256_iter') return null;
  const rounds = parseInt(parts[1], 10) || 2000;
  const salt = parts[2];
  const expected = parts[3];
  const computedFull = hashPasswordIterated(password, salt, rounds);
  const computedHex = computedFull.split('$')[3];
  try {
    const ok = crypto.timingSafeEqual(Buffer.from(computedHex, 'hex'), Buffer.from(expected, 'hex'));
    return ok ? computedHex : null;
  } catch {
    return null;
  }
}

function upsertGovernanceUser(store, { email_usuario, nome, tipo_usuario, grupo, senha = '', status }) {
  const email = String(email_usuario || '').trim().toLowerCase();
  if (!email) return null;
  store.users = Array.isArray(store.users) ? store.users : [];
  const groupsMap = new Map((store.groups || []).map(g => [String(g.nome || '').toLowerCase(), g]));
  const hasGroupArg = grupo !== undefined;
  const cleanGrp = hasGroupArg ? String(grupo || '').trim() : '';
  const matchedGrp = cleanGrp ? groupsMap.get(cleanGrp.toLowerCase()) : null;
  const hasTipoArg = tipo_usuario !== undefined && tipo_usuario !== '';
  const finalTipo = String(tipo_usuario || 'EXTERNO').toUpperCase() === 'INTERNO' ? 'INTERNO' : 'EXTERNO';
  const now = new Date().toISOString();

  const idx = store.users.findIndex(u => String(u.email_usuario || '').toLowerCase() === email);
  if (idx >= 0) {
    const cur = store.users[idx];
    const nextHash = senha ? hashPasswordIterated(senha) : (cur.senha_hash || '');
    store.users[idx] = {
      ...cur,
      email_usuario: email,
      nome: nome ? String(nome).trim() : (cur.nome || email.split('@')[0]),
      tipo_usuario: hasTipoArg ? finalTipo : (cur.tipo_usuario || 'EXTERNO'),
      grupo: hasGroupArg ? (matchedGrp ? matchedGrp.nome : cleanGrp) : (cur.grupo || ''),
      rls_regra: hasGroupArg ? (matchedGrp?.rlsRegra || '') : (cur.rls_regra || ''),
      senha_hash: nextHash,
      status: status || cur.status || 'ATIVO',
      updatedAt: now
    };
    return store.users[idx];
  }

  const usr = {
    id: `USER#${email}`,
    email_usuario: email,
    nome: String(nome || '').trim() || email.split('@')[0],
    tipo_usuario: hasTipoArg ? finalTipo : 'EXTERNO',
    grupo: matchedGrp ? matchedGrp.nome : cleanGrp,
    rls_regra: matchedGrp?.rlsRegra || '',
    senha_hash: senha ? hashPasswordIterated(senha) : '',
    status: status || 'ATIVO',
    createdAt: now,
    updatedAt: now
  };
  store.users.push(usr);
  return usr;
}

function loadGovernanceStore() {
  let store = { storageMode: 's3_lakehouse_governance', dynamoReady: false, dashboards: {}, groups: [], users: [], accesses: [], auditLogs: [] };
  if (fs.existsSync(GOVERNANCE_LOCAL_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(GOVERNANCE_LOCAL_FILE, 'utf8'));
      store = { ...store, ...parsed };
    } catch {}
  }
  store.groups = Array.isArray(store.groups) ? store.groups : [];
  store.users = Array.isArray(store.users) ? store.users : [];
  store.auditLogs = Array.isArray(store.auditLogs) ? store.auditLogs : [];

  // Ensure every access email exists inside store.users seamlessly
  const userSet = new Set(store.users.map(u => String(u.email_usuario || '').toLowerCase()));
  (store.accesses || []).forEach(acc => {
    const em = String(acc.email_usuario || '').trim().toLowerCase();
    if (em && !userSet.has(em)) {
      userSet.add(em);
      store.users.push({
        id: `USER#${em}`,
        email_usuario: em,
        nome: em.split('@')[0],
        tipo_usuario: 'EXTERNO',
        grupo: String(acc.grupo || '').trim(),
        rls_regra: String(acc.rls_regra || '').trim(),
        senha_hash: '',
        status: 'ATIVO',
        createdAt: acc.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    }
  });

  store.accesses = (store.accesses || []).map(acc => ({
    ...acc,
    grupo: String(acc.grupo || '').trim(),
    rls_regra: String(acc.rls_regra || '').trim(),
    token_status: computeTokenStatus(acc)
  }));
  return store;
}

function formatRlsRegraDisplay(campo, operador, regra) {
  const c = String(campo || '').trim();
  const r = String(regra ?? '').trim();
  const op = String(operador || '=').trim().toUpperCase();
  if (!c || r === '') return '';
  if (op === 'IN') return `${c} IN (${r})`;
  return `${c} ${op} ${r}`;
}

function upsertGovernanceGroup(store, { nome, fonte = '', campo = '', operador = '=', regra = '', descricao = '', rlsRegra = '' }) {
  const cleanName = String(nome || '').trim();
  if (!cleanName) return null;
  store.groups = Array.isArray(store.groups) ? store.groups : [];
  const existingIdx = store.groups.findIndex(g => String(g.nome || '').toLowerCase() === cleanName.toLowerCase());
  const now = new Date().toISOString();

  const cleanFonte = String(fonte || '').trim();
  const cleanCampo = String(campo || '').trim();
  const cleanOp = String(operador || '=').trim().toUpperCase();
  const cleanRegra = String(regra ?? '').trim();
  const computedExpr = formatRlsRegraDisplay(cleanCampo, cleanOp, cleanRegra) || String(rlsRegra || '').trim();

  if (existingIdx >= 0) {
    const existing = store.groups[existingIdx];
    store.groups[existingIdx] = {
      ...existing,
      nome: cleanName,
      fonte: cleanFonte || existing.fonte || '',
      campo: cleanCampo || existing.campo || '',
      operador: cleanCampo ? cleanOp : (existing.operador || '='),
      regra: cleanCampo ? cleanRegra : (existing.regra ?? ''),
      descricao: descricao !== undefined ? String(descricao || '').trim() : (existing.descricao || ''),
      rlsRegra: computedExpr || existing.rlsRegra || '',
      updatedAt: now
    };
    return store.groups[existingIdx];
  }
  const grp = {
    id: `grp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    nome: cleanName,
    fonte: cleanFonte,
    campo: cleanCampo,
    operador: cleanOp,
    regra: cleanRegra,
    descricao: String(descricao || '').trim(),
    rlsRegra: computedExpr,
    createdAt: now,
    updatedAt: now
  };
  store.groups.push(grp);
  return grp;
}

function saveGovernanceStore(store) {
  store.accesses = (store.accesses || []).map(acc => ({
    ...acc,
    token_status: computeTokenStatus(acc)
  }));
  fs.writeFileSync(GOVERNANCE_LOCAL_FILE, JSON.stringify(store, null, 2), 'utf8');

  // Mirror governance registry to S3 Lakehouse asynchronously
  if (ENV.AWS_ACCESS_KEY_ID && ENV.AWS_S3_BUCKET) {
    uploadToS3(GOVERNANCE_LOCAL_FILE, GOVERNANCE_S3_KEY, ENV.AWS_S3_BUCKET).catch(e => {
      console.warn('[Governance S3 Mirror Warning]', e.message);
    });
  }

  // Mirror governance accesses to AWS DynamoDB asynchronously if enabled
  if (store.dynamoReady && ENV.AWS_ACCESS_KEY_ID && ENV.AWS_SECRET_ACCESS_KEY) {
    syncStoreToDynamoDb(store).catch(e => {
      console.warn('[Governance DynamoDB Sync Warning]', e.message);
    });
  }
  return store;
}

function syncStoreToDynamoDb(store) {
  return new Promise((resolve) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
      return resolve({ synced: false, error: 'Credenciais AWS não configuradas.' });
    }
    const region = ENV.AWS_REGION || 'us-east-1';
    const dumpFile = path.join(GENERATED_DIR, `_ddb_sync_${Date.now()}.json`).replace(/\\/g, '/');

    // Single-table design inside dv_dash_governanca: ACCESS, USUARIO, GRUPO, ACCESS_LOG
    const allItems = [
      ...(store.accesses || []).map(a => ({ ...a, record_type: 'ACCESS' })),
      ...(store.users || []).map(u => ({ ...u, id: `USER#${String(u.email_usuario || '').toLowerCase()}`, record_type: 'USUARIO' })),
      ...(store.groups || []).map(g => ({ ...g, id: `GRP#${g.id}`, record_type: 'GRUPO' })),
      ...(store.auditLogs || []).slice(0, 250).map(l => ({ ...l, record_type: 'ACCESS_LOG' }))
    ];
    fs.writeFileSync(dumpFile, JSON.stringify(allItems), 'utf8');

    const pyScript = `
import boto3, json
try:
    items = json.load(open('${dumpFile}', encoding='utf-8'))
    ddb = boto3.resource('dynamodb',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    table = ddb.Table('${DYNAMO_TABLE_NAME}')
    existing_ids = set()
    scan = table.scan(ProjectionExpression='id')
    for it in scan.get('Items', []):
        if it.get('id'):
            existing_ids.add(it['id'])
    current_ids = {it['id'] for it in items if it.get('id')}
    for it in items:
        clean_it = {k: ('' if v is None else str(v)) for k, v in it.items()}
        table.put_item(Item=clean_it)
    for del_id in (existing_ids - current_ids):
        table.delete_item(Key={'id': del_id})
    print(json.dumps({'synced': True, 'count': len(items)}))
except Exception as e:
    print(json.dumps({'synced': False, 'error': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 20000 }, (err, stdout) => {
      try { if (fs.existsSync(dumpFile)) fs.unlinkSync(dumpFile); } catch {}
      try {
        resolve(JSON.parse((stdout || '').trim()));
      } catch (e) {
        resolve({ synced: false, error: err?.message || 'Erro ao sincronizar DynamoDB' });
      }
    });
  });
}

function checkDynamoDbGovernanceAccess() {
  return new Promise((resolve) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
      return resolve({ dynamoReady: false, message: 'Credenciais AWS não configuradas.' });
    }
    const region = ENV.AWS_REGION || 'us-east-1';
    const pyScript = `
import boto3, json
try:
    ddb = boto3.client('dynamodb',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    tables = ddb.list_tables().get('TableNames', [])
    created_now = False
    if '${DYNAMO_TABLE_NAME}' not in tables:
        ddb.create_table(
            TableName='${DYNAMO_TABLE_NAME}',
            KeySchema=[{'AttributeName': 'id', 'KeyType': 'HASH'}],
            AttributeDefinitions=[{'AttributeName': 'id', 'AttributeType': 'S'}],
            BillingMode='PAY_PER_REQUEST'
        )
        ddb.get_waiter('table_exists').wait(TableName='${DYNAMO_TABLE_NAME}')
        created_now = True
    print(json.dumps({'dynamoReady': True, 'createdNow': created_now, 'table': '${DYNAMO_TABLE_NAME}', 'message': 'Tabela DynamoDB ${DYNAMO_TABLE_NAME} ativa e sincronizada!'}))
except Exception as e:
    print(json.dumps({'dynamoReady': False, 'message': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 45000 }, (err, stdout) => {
      try {
        resolve(JSON.parse((stdout || '').trim()));
      } catch (e) {
        resolve({ dynamoReady: false, message: err?.message || 'Erro ao verificar DynamoDB' });
      }
    });
  });
}

function checkSesIdentities() {
  return new Promise((resolve) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !ENV.AWS_SECRET_ACCESS_KEY) {
      return resolve({ sesReady: false, verifiedIdentities: [], pendingIdentities: [], error: 'Credenciais AWS não configuradas.' });
    }
    const region = ENV.AWS_REGION || 'us-east-1';
    const pyScript = `
import boto3, json
try:
    ses = boto3.client('ses',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    ids = ses.list_identities().get('Identities', [])
    attrs = ses.get_identity_verification_attributes(Identities=ids).get('VerificationAttributes', {}) if ids else {}
    verified = [k for k, v in attrs.items() if v.get('VerificationStatus') == 'Success']
    pending = [k for k, v in attrs.items() if v.get('VerificationStatus') != 'Success']
    print(json.dumps({'sesReady': True, 'verifiedIdentities': verified, 'pendingIdentities': pending, 'allIdentities': {k: v.get('VerificationStatus') for k, v in attrs.items()}}))
except Exception as e:
    print(json.dumps({'sesReady': False, 'verifiedIdentities': [], 'pendingIdentities': [], 'error': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 15000 }, (err, stdout) => {
      try {
        resolve(JSON.parse((stdout || '').trim()));
      } catch (e) {
        resolve({ sesReady: false, verifiedIdentities: [], pendingIdentities: [], error: err?.message || 'Erro ao consultar SES' });
      }
    });
  });
}

function buildAccessManifest(bucket, pasta, store) {
  const dashKey = `${bucket}/${pasta}`;
  const dashMeta = store.dashboards?.[dashKey];
  if (!dashMeta || !dashMeta.requireAuth || !dashMeta.dashKeyHex) {
    return { bucket, pasta, dash: dashMeta?.dash || pasta, requireAuth: false, entries: [] };
  }

  const groupsMap = new Map((store.groups || []).map(g => [String(g.nome || '').toLowerCase(), g]));
  const entries = (store.accesses || [])
    .filter(a => a.bucket === bucket && a.pasta === pasta)
    .map(a => {
      const emailNorm = String(a.email_usuario || '').trim().toLowerCase();
      const tokNorm = String(a.token || '').trim();
      const grpName = String(a.grupo || '').trim();
      const grpMeta = grpName ? groupsMap.get(grpName.toLowerCase()) : null;
      const lookupHash = sha256HexNode(`${emailNorm}:${tokNorm}`);
      const wrapKeyHex = sha256HexNode(`${emailNorm}:${tokNorm}:wrap`);
      const wrappedKey = streamXorEncryptBase64(dashMeta.dashKeyHex, wrapKeyHex);
      return {
        lookupHash,
        wrappedKey,
        grupo: grpName,
        rls_regra: String(a.rls_regra || grpMeta?.rlsRegra || '').trim(),
        rls: (grpMeta?.campo || a.rls_campo) ? {
          fonte: grpMeta?.fonte || a.rls_fonte || '',
          campo: grpMeta?.campo || a.rls_campo || '',
          operador: grpMeta?.operador || a.rls_operador || '=',
          valor: grpMeta?.regra ?? a.rls_valor ?? ''
        } : null,
        expiracao_token: a.expiracao_token,
        token_status: computeTokenStatus(a)
      };
    });

  return {
    bucket,
    pasta,
    dash: dashMeta.dash,
    requireAuth: true,
    updatedAt: new Date().toISOString(),
    entries
  };
}

function syncAccessJsonToS3(bucket, pasta, store) {
  return new Promise((resolve) => {
    if (!ENV.AWS_ACCESS_KEY_ID || !bucket || !pasta) return resolve({ synced: false });
    const manifest = buildAccessManifest(bucket, pasta, store);
    const tmpFile = path.join(GENERATED_DIR, `_access_${pasta}_${Date.now()}.json`).replace(/\\/g, '/');
    fs.writeFileSync(tmpFile, JSON.stringify(manifest, null, 2), 'utf8');
    const s3Key = `dashboards/${pasta}/access.json`;
    const region = ENV.AWS_REGION || 'us-east-1';

    const pyScript = `
import boto3, json
try:
    s3 = boto3.client('s3',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    s3.upload_file('${tmpFile}', '${bucket}', '${s3Key}', ExtraArgs={'ContentType': 'application/json; charset=utf-8', 'CacheControl': 'no-cache, no-store'})
    print(json.dumps({'synced': True, 'count': ${manifest.entries.length}}))
except Exception as e:
    print(json.dumps({'synced': False, 'error': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 15000 }, (err, stdout) => {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
      try { resolve(JSON.parse((stdout || '').trim())); } catch { resolve({ synced: false }); }
    });
  });
}

function buildPortalUsersManifest(bucket, store) {
  const internalUsers = (store.users || []).filter(u =>
    u.tipo_usuario === 'INTERNO' && u.status !== 'BLOQUEADO' && u.senha_hash
  );
  const usersOut = internalUsers.map(u => {
    const parts = String(u.senha_hash || '').split('$');
    if (parts.length !== 4) return null;
    const rounds = parseInt(parts[1], 10) || 2000;
    const salt = parts[2];
    const pwdHashHex = parts[3];
    const emailNorm = String(u.email_usuario || '').trim().toLowerCase();

    const userDashboards = (store.accesses || [])
      .filter(a =>
        String(a.email_usuario || '').toLowerCase() === emailNorm &&
        computeTokenStatus(a) === 'ATIVO'
      )
      .map(a => ({
        bucket: a.bucket,
        pasta: a.pasta,
        dash: a.dash,
        url: a.url,
        token: a.token,
        grupo: a.grupo || u.grupo || '',
        rls_regra: a.rls_regra || u.rls_regra || '',
        expiracao_token: a.expiracao_token
      }));

    const keyringKey = sha256HexNode(`${pwdHashHex}:keyring`);
    const wrappedKeyringB64 = streamXorEncryptBase64(JSON.stringify({ dashboards: userDashboards }), keyringKey);

    return {
      emailHash: sha256HexNode(emailNorm),
      nome: u.nome || emailNorm,
      tipo_usuario: 'INTERNO',
      grupo: u.grupo || '',
      status: u.status || 'ATIVO',
      salt,
      rounds,
      pwdHashHex,
      wrappedKeyringB64
    };
  }).filter(Boolean);

  return {
    bucket,
    updatedAt: new Date().toISOString(),
    users: usersOut
  };
}

function syncPortalToS3(bucket, store) {
  return new Promise((resolve) => {
    const targetBucket = bucket || ENV.AWS_HTML_BUCKET;
    if (!ENV.AWS_ACCESS_KEY_ID || !targetBucket) return resolve({ synced: false });
    const portalTplPath = path.join(PUBLIC_DIR, 'portal.html');
    if (!fs.existsSync(portalTplPath)) return resolve({ synced: false, error: 'portal.html não encontrado.' });

    const govApiBase = ENV.PUBLIC_API_URL || 'http://localhost:3050';
    const portalHtml = fs.readFileSync(portalTplPath, 'utf8').replace('__PORTAL_GOV_API__', govApiBase);
    const portalManifest = buildPortalUsersManifest(targetBucket, store);

    const tmpHtml = path.join(GENERATED_DIR, `_portal_idx_${Date.now()}.html`).replace(/\\/g, '/');
    const tmpJson = path.join(GENERATED_DIR, `_portal_usr_${Date.now()}.json`).replace(/\\/g, '/');
    fs.writeFileSync(tmpHtml, portalHtml, 'utf8');
    fs.writeFileSync(tmpJson, JSON.stringify(portalManifest, null, 2), 'utf8');
    const region = ENV.AWS_REGION || 'us-east-1';

    const pyScript = `
import boto3, json
try:
    s3 = boto3.client('s3',
        aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}',
        aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None),
        region_name='${region}'
    )
    s3.upload_file('${tmpHtml}', '${targetBucket}', 'portal/index.html', ExtraArgs={'ContentType': 'text/html; charset=utf-8', 'CacheControl': 'no-cache, no-store'})
    s3.upload_file('${tmpJson}', '${targetBucket}', 'portal/portal-users.json', ExtraArgs={'ContentType': 'application/json; charset=utf-8', 'CacheControl': 'no-cache, no-store'})
    print(json.dumps({'synced': True, 'portalUrl': 'https://${targetBucket}.s3.amazonaws.com/portal/index.html', 'internalUsers': ${portalManifest.users.length}}))
except Exception as e:
    print(json.dumps({'synced': False, 'error': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 20000 }, (err, stdout) => {
      try { if (fs.existsSync(tmpHtml)) fs.unlinkSync(tmpHtml); } catch {}
      try { if (fs.existsSync(tmpJson)) fs.unlinkSync(tmpJson); } catch {}
      try { resolve(JSON.parse((stdout || '').trim())); } catch { resolve({ synced: false }); }
    });
  });
}

function wrapHtmlWithAuthGate(plainDashboardHtml, { dashTitle, bucket, pasta, dashKeyHex }) {
  const encryptedBase64 = streamXorEncryptBase64(plainDashboardHtml, dashKeyHex);
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>🔒 Acesso Restrito — ${dashTitle}</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', sans-serif;
      background: radial-gradient(circle at top, #172554 0%, #090d16 70%);
      color: #f8fafc;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .gate-card {
      width: 100%;
      max-width: 440px;
      background: rgba(15, 23, 42, 0.92);
      border: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 18px;
      padding: 32px 28px;
      box-shadow: 0 25px 60px rgba(0, 0, 0, 0.55);
    }
    .gate-icon { font-size: 2.5rem; margin-bottom: 10px; }
    h1 { font-size: 1.25rem; font-weight: 800; margin-bottom: 6px; }
    .gate-sub { font-size: 0.84rem; color: #94a3b8; line-height: 1.45; margin-bottom: 18px; }
    .gate-meta {
      font-size: 0.75rem;
      background: rgba(59, 130, 246, 0.12);
      border: 1px solid rgba(59, 130, 246, 0.28);
      color: #93c5fd;
      padding: 8px 12px;
      border-radius: 8px;
      margin-bottom: 18px;
    }
    .field { margin-bottom: 14px; }
    label { display: block; font-size: 0.78rem; font-weight: 600; color: #cbd5e1; margin-bottom: 5px; }
    input {
      width: 100%;
      padding: 11px 13px;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(2, 6, 23, 0.75);
      color: #fff;
      font-size: 0.9rem;
      outline: none;
    }
    input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59,130,246,0.25); }
    button {
      width: 100%;
      padding: 12px;
      border: none;
      border-radius: 10px;
      background: linear-gradient(135deg, #3b82f6, #8b5cf6);
      color: #fff;
      font-weight: 700;
      font-size: 0.94rem;
      cursor: pointer;
      margin-top: 6px;
    }
    button:disabled { opacity: 0.6; cursor: wait; }
    .err-box {
      margin-top: 14px;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: #fca5a5;
      font-size: 0.82rem;
      display: none;
    }
  </style>
</head>
<body>
  <div class="gate-card">
    <div class="gate-icon">🛡️</div>
    <h1>Acesso Protegido ao Dashboard</h1>
    <p class="gate-sub">Informe seu <strong>E-mail cadastrado</strong> e o <strong>Token de Acesso</strong> para visualizar este painel.</p>
    <div class="gate-meta">
      📊 <strong>${dashTitle}</strong><br>
      📁 Pasta: <code>${bucket}/${pasta}</code>
    </div>
    <form id="dvGateForm">
      <div class="field">
        <label for="dvEmail">E-mail do Usuário</label>
        <input type="email" id="dvEmail" required placeholder="seu.email@empresa.com">
      </div>
      <div class="field">
        <label for="dvToken">Token de Acesso</label>
        <input type="text" id="dvToken" required placeholder="dv_tok_...">
      </div>
      <button type="submit" id="dvBtnUnlock">🔓 Validar & Abrir Dashboard</button>
    </form>
    <div class="err-box" id="dvGateError"></div>
  </div>

  <script>
    const DV_ENCRYPTED_HTML = ${JSON.stringify(encryptedBase64)};

    // Pure-JS FIPS 180-4 SHA-256 (works over HTTPS, HTTP S3 Website, and file://)
    function dvSha256Bytes(msgBytes) {
      const K = new Uint32Array([
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
      ]);
      const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
      const l = msgBytes.length;
      const bitLenHi = Math.floor((l * 8) / 0x100000000);
      const bitLenLo = (l * 8) >>> 0;
      const paddedLen = Math.ceil((l + 9) / 64) * 64;
      const padded = new Uint8Array(paddedLen);
      padded.set(msgBytes);
      padded[l] = 0x80;
      const dv = new DataView(padded.buffer);
      dv.setUint32(paddedLen - 8, bitLenHi, false);
      dv.setUint32(paddedLen - 4, bitLenLo, false);

      const W = new Uint32Array(64);
      const rotr = (x, n) => (x >>> n) | (x << (32 - n));
      for (let off = 0; off < paddedLen; off += 64) {
        for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
        for (let i = 16; i < 64; i++) {
          const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
          const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
          W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let i = 0; i < 64; i++) {
          const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
          const ch = (e & f) ^ ((~e) & g);
          const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
          const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const temp2 = (S0 + maj) >>> 0;
          h = g; g = f; f = e; e = (d + temp1) >>> 0;
          d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
      }
      const out = new Uint8Array(32);
      const outDv = new DataView(out.buffer);
      for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, H[i], false);
      return out;
    }

    function dvSha256Hex(str) {
      const bytes = dvSha256Bytes(new TextEncoder().encode(str));
      return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    function dvDecryptBase64(b64, keyHex) {
      const bin = atob(b64);
      const cipher = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) cipher[i] = bin.charCodeAt(i);
      const out = new Uint8Array(cipher.length);
      const enc = new TextEncoder();
      let offset = 0, counter = 0;
      while (offset < cipher.length) {
        const block = dvSha256Bytes(enc.encode(keyHex + ':' + counter));
        const len = Math.min(32, cipher.length - offset);
        for (let i = 0; i < len; i++) out[offset + i] = cipher[offset + i] ^ block[i];
        offset += len;
        counter++;
      }
      return new TextDecoder().decode(out);
    }

    const DV_PORTAL_URL = ${JSON.stringify(`https://${bucket}.s3.amazonaws.com/portal/index.html`)};
    const DV_AUDIT_API = ${JSON.stringify(ENV.PUBLIC_API_URL || 'http://localhost:3050')};
    const DV_DASH_META = ${JSON.stringify({ bucket, pasta, dash: dashTitle })};

    function dvRecordAuditLog(email, entry, metodoAcesso) {
      try {
        fetch(DV_AUDIT_API + '/api/governance/audit-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
          body: JSON.stringify({
            bucket: DV_DASH_META.bucket,
            pasta: DV_DASH_META.pasta,
            dash: DV_DASH_META.dash,
            email_usuario: email,
            grupo: entry.grupo || '',
            rls_regra: entry.rls_regra || '',
            metodo_acesso: metodoAcesso || 'TOKEN_GATE'
          })
        }).catch(() => {});
      } catch (_) {}
    }

    async function dvVerifyAndRender(emailRaw, tokenRaw, metodoAcesso) {
      const email = String(emailRaw || '').trim().toLowerCase();
      const token = String(tokenRaw || '').trim();
      const res = await fetch('./access.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('Não foi possível consultar a lista de permissões (HTTP ' + res.status + ').');
      const manifest = await res.json();
      const hash = dvSha256Hex(email + ':' + token);
      const entry = (manifest.entries || []).find(item => item.lookupHash === hash);
      if (!entry) {
        throw new Error('E-mail ou Token inválido / sem permissão para este dashboard.');
      }
      if (entry.token_status === 'REVOGADO') {
        throw new Error('Acesso revogado pelo administrador.');
      }
      if (entry.expiracao_token && Date.now() > Date.parse(entry.expiracao_token)) {
        throw new Error('Token expirado em ' + new Date(entry.expiracao_token).toLocaleString('pt-BR') + '. Solicite renovação.');
      }
      const wrapKeyHex = dvSha256Hex(email + ':' + token + ':wrap');
      const dashKeyHex = dvDecryptBase64(entry.wrappedKey, wrapKeyHex);
      const decryptedHtml = dvDecryptBase64(DV_ENCRYPTED_HTML, dashKeyHex);

      if (!decryptedHtml || !decryptedHtml.includes('<')) {
        throw new Error('Falha ao descriptografar conteúdo do dashboard.');
      }

      dvRecordAuditLog(email, entry, metodoAcesso);

      const grpBadge = entry.grupo ? (' • Grupo RLS: <strong style="color:#c4b5fd;">' + entry.grupo + (entry.rls_regra ? ' (' + entry.rls_regra + ')' : '') + '</strong>') : '';
      const expLabel = entry.expiracao_token ? (' • Expira em: ' + new Date(entry.expiracao_token).toLocaleString('pt-BR')) : ' • Acesso Permanente (Portal)';
      const portalBackLink = (metodoAcesso === 'PORTAL_INTERNO') ? '<a href="' + DV_PORTAL_URL + '" target="_top" style="background:rgba(59,130,246,0.2);color:#93c5fd;border:1px solid rgba(59,130,246,0.35);padding:4px 10px;border-radius:6px;text-decoration:none;margin-right:6px;">🏢 Portal</a>' : '';
      const ctxJson = JSON.stringify({ email: email, grupo: entry.grupo || '', rls_regra: entry.rls_regra || '', rls: entry.rls || null }).replace(/</g, '\\u003c');
      const ctxScript = '<scr' + 'ipt>window.DV_USER_CONTEXT=' + ctxJson + ';</scr' + 'ipt>';
      const badgeBar = ctxScript + '<div style="background:#0f172a;border-bottom:1px solid rgba(148,163,184,0.2);padding:8px 20px;display:flex;justify-content:space-between;align-items:center;font-family:Inter,sans-serif;font-size:12px;color:#94a3b8;"><span>🛡️ Sessão autenticada: <strong style="color:#6ee7b7;">' + email + '</strong>' + grpBadge + expLabel + '</span><div>' + portalBackLink + '<button onclick="location.reload()" style="background:rgba(255,255,255,0.08);color:#fff;border:1px solid rgba(255,255,255,0.15);padding:4px 10px;border-radius:6px;cursor:pointer;">🔒 Sair</button></div></div>';
      const finalRendered = decryptedHtml.replace(/<body([^>]*)>/i, '<body$1>' + badgeBar);
      document.open();
      document.write(finalRendered);
      document.close();
    }

    document.getElementById('dvGateForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('dvEmail').value.trim().toLowerCase();
      const token = document.getElementById('dvToken').value.trim();
      const errEl = document.getElementById('dvGateError');
      const btn = document.getElementById('dvBtnUnlock');
      errEl.style.display = 'none';
      btn.disabled = true;
      btn.textContent = '⏳ Verificando acesso...';

      try {
        await dvVerifyAndRender(email, token, 'TOKEN_GATE');
      } catch (err) {
        errEl.textContent = '❌ ' + err.message;
        errEl.style.display = 'block';
        btn.disabled = false;
        btn.textContent = '🔓 Validar & Abrir Dashboard';
      }
    });

    // Auto-unlock seamless workspace navigation for Internal Portal sessions
    (async function tryPortalAutoUnlock() {
      try {
        if (location.hash && location.hash.includes('dvPortal=')) {
          const raw = decodeURIComponent(location.hash.split('dvPortal=')[1] || '');
          const payload = JSON.parse(raw);
          if (payload && payload.email && payload.token) {
            try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
            await dvVerifyAndRender(payload.email, payload.token, 'PORTAL_INTERNO');
            return;
          }
        }
        const sessRaw = sessionStorage.getItem('dv_portal_session');
        if (sessRaw) {
          const sess = JSON.parse(sessRaw);
          const match = (sess.dashboards || []).find(d => d.pasta === DV_DASH_META.pasta && d.token);
          if (match && sess.email) {
            await dvVerifyAndRender(sess.email, match.token, 'PORTAL_INTERNO');
          }
        }
      } catch (_) {}
    })();
  </script>
</body>
</html>`;
}

function sendGovernanceEmail({ method = 'ses', toEmail, subject, htmlBody, textBody, smtpConfig = {} }) {
  return new Promise((resolve, reject) => {
    const cleanTo = String(toEmail || '').trim();
    if (!cleanTo) return reject(new Error('E-mail de destino inválido.'));

    if (method === 'ses') {
      const configuredFrom = (smtpConfig.fromEmail || ENV.AWS_SES_FROM || '').trim();
      const region = ENV.AWS_REGION || 'us-east-1';
      const payloadFile = path.join(GENERATED_DIR, `_ses_${Date.now()}.json`).replace(/\\/g, '/');
      fs.writeFileSync(payloadFile, JSON.stringify({ to: cleanTo, from: configuredFrom, subject, html: htmlBody, text: textBody }), 'utf8');

      const pyScript = `
import boto3, json
try:
    d = json.load(open('${payloadFile}', encoding='utf-8'))
    ses = boto3.client('ses', aws_access_key_id='${ENV.AWS_ACCESS_KEY_ID}', aws_secret_access_key='${ENV.AWS_SECRET_ACCESS_KEY}', aws_session_token=('${process.env.AWS_SESSION_TOKEN || ''}' or None), region_name='${region}')
    from_addr = d.get('from', '').strip()
    if not from_addr:
        ids = ses.list_identities().get('Identities', [])
        attrs = ses.get_identity_verification_attributes(Identities=ids).get('VerificationAttributes', {}) if ids else {}
        verified = [k for k, v in attrs.items() if v.get('VerificationStatus') == 'Success']
        domains = [k for k in verified if '@' not in k]
        emails = [k for k in verified if '@' in k]
        if domains:
            from_addr = 'tokens@' + domains[0]
        elif emails:
            from_addr = emails[0]
        else:
            raise Exception('Nenhuma identidade/remetente verificada no Amazon SES (${region}). Cadastre e confirme seu domínio ou e-mail em AWS SES -> Identities.')
    res = ses.send_email(
        Source=from_addr,
        Destination={'ToAddresses': [d['to']]},
        Message={
            'Subject': {'Data': d['subject'], 'Charset': 'UTF-8'},
            'Body': {'Text': {'Data': d['text'], 'Charset': 'UTF-8'}, 'Html': {'Data': d['html'], 'Charset': 'UTF-8'}}
        }
    )
    print(json.dumps({'success': True, 'provider': 'aws_ses', 'from': from_addr, 'messageId': res.get('MessageId')}))
except Exception as e:
    print(json.dumps({'success': False, 'error': str(e)}))
`;
      return execFile('python', ['-c', pyScript], { timeout: 20000 }, (err, stdout) => {
        try { if (fs.existsSync(payloadFile)) fs.unlinkSync(payloadFile); } catch {}
        try {
          const parsed = JSON.parse((stdout || '').trim());
          if (parsed.success) return resolve(parsed);
          return reject(new Error(parsed.error || 'Falha AWS SES'));
        } catch {
          return reject(new Error(err?.message || 'Falha AWS SES'));
        }
      });
    }

    // Personal Gmail / SMTP via Python smtplib (zero extra cost)
    const smtpUser = (smtpConfig.user || ENV.SMTP_USER || '').trim();
    const smtpPass = (smtpConfig.pass || ENV.SMTP_PASS || '').trim();
    const smtpHost = (smtpConfig.host || ENV.SMTP_HOST || 'smtp.gmail.com').trim();
    const smtpPort = Number(smtpConfig.port || ENV.SMTP_PORT || 587);

    if (!smtpUser || !smtpPass) {
      return reject(new Error('Configure seu e-mail Gmail e Senha de App (ou configure AWS SES no IAM) para enviar diretamente.'));
    }

    const payloadFile = path.join(GENERATED_DIR, `_smtp_${Date.now()}.json`).replace(/\\/g, '/');
    fs.writeFileSync(payloadFile, JSON.stringify({
      user: smtpUser, pass: smtpPass, host: smtpHost, port: smtpPort,
      to: cleanTo, subject, html: htmlBody, text: textBody
    }), 'utf8');

    const pyScript = `
import smtplib, json
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
try:
    d = json.load(open('${payloadFile}', encoding='utf-8'))
    msg = MIMEMultipart('alternative')
    msg['Subject'] = d['subject']
    msg['From'] = d['user']
    msg['To'] = d['to']
    msg.attach(MIMEText(d['text'], 'plain', 'utf-8'))
    msg.attach(MIMEText(d['html'], 'html', 'utf-8'))
    with smtplib.SMTP(d['host'], int(d['port']), timeout=20) as server:
        server.starttls()
        server.login(d['user'], d['pass'])
        server.send_message(msg)
    print(json.dumps({'success': True, 'provider': 'smtp', 'from': d['user'], 'to': d['to']}))
except Exception as e:
    print(json.dumps({'success': False, 'error': str(e)}))
`;
    execFile('python', ['-c', pyScript], { timeout: 25000 }, (err, stdout) => {
      try { if (fs.existsSync(payloadFile)) fs.unlinkSync(payloadFile); } catch {}
      try {
        const parsed = JSON.parse((stdout || '').trim());
        if (parsed.success) return resolve(parsed);
        return reject(new Error(parsed.error || 'Falha SMTP'));
      } catch {
        return reject(new Error(err?.message || 'Falha SMTP'));
      }
    });
  });
}

// =========================================================================
// PLATFORM SESSION AUTH GATE (active when PLATFORM_AUTH_REQUIRED=1 in Prod)
// =========================================================================
const PLATFORM_AUTH_REQUIRED = (process.env.PLATFORM_AUTH_REQUIRED || ENV.PLATFORM_AUTH_REQUIRED || '0') === '1';
const PLATFORM_SESSION_SECRET = process.env.PLATFORM_SESSION_SECRET || ENV.PLATFORM_SESSION_SECRET || crypto.createHash('sha256').update(
  `${process.env.AWS_S3_BUCKET || ENV.AWS_S3_BUCKET || 'dv_platform'}:${process.env.PLATFORM_ADMIN_EMAIL || ENV.PLATFORM_ADMIN_EMAIL || 'admin'}:${process.env.PLATFORM_ADMIN_PASS || ENV.PLATFORM_ADMIN_PASS || 'local'}`
).digest('hex');

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function signSessionToken(payloadObj) {
  const data = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', PLATFORM_SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', PLATFORM_SESSION_SECRET).update(data).digest('base64url');
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getAuthenticatedSession(req) {
  const cookies = parseCookies(req);
  return verifySessionToken(cookies.dv_platform_session);
}

// One-time password storage for Admin Guest account ("convidado") — Local + DynamoDB
const GUEST_AUTH_FILE = path.join(DATA_DIR, 'guest_auth.json');

function syncGuestAuthDynamoDB(mode, record = null) {
  return new Promise((resolve) => {
    const ak = process.env.AWS_ACCESS_KEY_ID || ENV.AWS_ACCESS_KEY_ID;
    const sk = process.env.AWS_SECRET_ACCESS_KEY || ENV.AWS_SECRET_ACCESS_KEY;
    const st = process.env.AWS_SESSION_TOKEN || ENV.AWS_SESSION_TOKEN || '';
    const reg = process.env.AWS_REGION || ENV.AWS_REGION || 'us-east-1';
    if (!ak || !sk) return resolve(null);

    const payloadJson = JSON.stringify({ mode, record: record || {} });
    const pyScript = `
import boto3, json, sys, os
req = json.loads(sys.stdin.read())
try:
    ddb = boto3.client(
        'dynamodb',
        aws_access_key_id='${ak}',
        aws_secret_access_key='${sk}',
        aws_session_token=('${st}' or None),
        region_name='${reg}'
    )
    table = 'dv_dash_governanca'
    if req['mode'] == 'put':
        rec = req['record']
        ddb.put_item(TableName=table, Item={
            'id_acesso': {'S': 'AUTH#convidado'},
            'record_type': {'S': 'AUTH_GUEST'},
            'senha_hash': {'S': str(rec.get('senha_hash') or '')},
            'used': {'BOOL': bool(rec.get('used', False))},
            'updated_at': {'S': str(rec.get('updatedAt') or '')}
        })
        print(json.dumps({'ok': True}))
    else:
        res = ddb.get_item(TableName=table, Key={'id_acesso': {'S': 'AUTH#convidado'}})
        it = res.get('Item')
        if not it:
            print(json.dumps(None))
        else:
            print(json.dumps({
                'senha_hash': it.get('senha_hash', {}).get('S', ''),
                'used': bool(it.get('used', {}).get('BOOL', True)),
                'updatedAt': it.get('updated_at', {}).get('S', '')
            }))
except Exception:
    print(json.dumps(None))
`;
    const child = execFile('python', ['-c', pyScript], { timeout: 12000 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse((stdout || '').trim() || 'null')); } catch { resolve(null); }
    });
    child.stdin.write(payloadJson);
    child.stdin.end();
  });
}

async function saveGuestAuthRecord(rec) {
  try { fs.writeFileSync(GUEST_AUTH_FILE, JSON.stringify(rec, null, 2), 'utf8'); } catch {}
  await syncGuestAuthDynamoDB('put', rec);
}

async function loadGuestAuthRecord() {
  if (fs.existsSync(GUEST_AUTH_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(GUEST_AUTH_FILE, 'utf8') || 'null');
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
  }
  const fromDdb = await syncGuestAuthDynamoDB('get');
  if (fromDdb) {
    try { fs.writeFileSync(GUEST_AUTH_FILE, JSON.stringify(fromDdb, null, 2), 'utf8'); } catch {}
  }
  return fromDdb;
}

// =========================================================================
// HTTP SERVER & API
// =========================================================================
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost:3050'}`);
  const pathname = decodeURIComponent(parsedUrl.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range'
    });
    return res.end();
  }

  // Healthcheck for AWS Lambda Web Adapter
  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJSON(res, 200, { ok: true, env: IS_LAMBDA ? 'aws_lambda' : 'local', authRequired: PLATFORM_AUTH_REQUIRED });
  }

  // Platform Auth Endpoints
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const sess = getAuthenticatedSession(req);
    return sendJSON(res, 200, { success: true, authRequired: PLATFORM_AUTH_REQUIRED, authenticated: Boolean(sess) || !PLATFORM_AUTH_REQUIRED, user: sess || null });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'dv_platform_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
    });
    return res.end(JSON.stringify({ success: true }));
  }

  if (pathname === '/api/auth/guest-password' && req.method === 'POST') {
    try {
      const numPart = String(crypto.randomInt(1000, 9999));
      const hexPart = crypto.randomBytes(2).toString('hex').toUpperCase();
      const plainPassword = `DV-${numPart}-${hexPart}`;
      const rec = {
        senha_hash: hashPasswordIterated(plainPassword),
        used: false,
        updatedAt: new Date().toISOString()
      };
      await saveGuestAuthRecord(rec);
      return sendJSON(res, 200, {
        success: true,
        username: 'convidado',
        password: plainPassword,
        message: 'Senha de uso único gerada! Após entrar, ela expira automaticamente no próximo login.'
      });
    } catch (e) {
      return sendJSON(res, 500, { success: false, error: e.message });
    }
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const body = await parseBody(req);
      const email = String(body.email || body.username || '').trim().toLowerCase();
      const password = String(body.password || '').trim();
      if (!email || !password) return sendJSON(res, 400, { success: false, error: 'Informe usuário/e-mail e senha.' });

      let authedUser = null;
      let sessionTtlSec = 7 * 24 * 3600;

      // 1) Guest Admin ("convidado") with one-time password (burns immediately upon successful login!)
      if (email === 'convidado') {
        const guestRec = await loadGuestAuthRecord();
        if (!guestRec || guestRec.used || !guestRec.senha_hash || !verifyPasswordIterated(password, guestRec.senha_hash)) {
          return sendJSON(res, 401, {
            success: false,
            error: 'Senha de convidado inválida ou já expirada. Clique em "Gerar Senha de Convidado" para gerar uma nova.'
          });
        }
        // Expire immediately so it cannot be reused on the next login
        await saveGuestAuthRecord({ senha_hash: '', used: true, updatedAt: new Date().toISOString() });
        authedUser = { email: 'convidado', nome: 'Convidado (Admin Temporário)', tipo: 'INTERNO', role: 'GUEST_ADMIN' };
        sessionTtlSec = 12 * 3600;
      }

      // 2) Master Admin from environment variables
      if (!authedUser) {
        const adminEmail = (process.env.PLATFORM_ADMIN_EMAIL || ENV.PLATFORM_ADMIN_EMAIL || '').trim().toLowerCase();
        const adminPass = process.env.PLATFORM_ADMIN_PASS || ENV.PLATFORM_ADMIN_PASS || '';
        if (adminEmail && adminPass && email === adminEmail && password === adminPass) {
          authedUser = { email, nome: 'Deivid Rodrigues (Admin)', tipo: 'INTERNO', role: 'ADMIN' };
        }
      }

      // 3) Internal Users from DynamoDB Governance
      if (!authedUser) {
        const store = loadGovernanceStore();
        const found = (store.users || []).find(u =>
          String(u.email || '').toLowerCase() === email &&
          String(u.tipo || '').toUpperCase() === 'INTERNO' &&
          String(u.status || 'ATIVO').toUpperCase() === 'ATIVO'
        );
        if (found && found.senha_hash && verifyPasswordIterated(password, found.senha_hash)) {
          authedUser = { email: found.email, nome: found.nome || found.email, tipo: 'INTERNO' };
        }
      }

      if (!authedUser) {
        return sendJSON(res, 401, { success: false, error: 'Usuário/e-mail ou senha inválidos.' });
      }

      const token = signSessionToken({ ...authedUser, exp: Date.now() + sessionTtlSec * 1000 });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': `dv_platform_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionTtlSec}`
      });
      return res.end(JSON.stringify({ success: true, user: authedUser }));
    } catch (e) {
      return sendJSON(res, 500, { success: false, error: e.message });
    }
  }

  // Enforce Platform Auth Gate in Production (when PLATFORM_AUTH_REQUIRED=1)
  if (PLATFORM_AUTH_REQUIRED && !DEMO_MODE) {
    const isPublicPath =
      pathname === '/login.html' ||
      pathname === '/portal.html' ||
      pathname === '/api/portal/login' ||
      pathname === '/api/governance/audit-log' ||
      pathname.startsWith('/css/') ||
      pathname.startsWith('/vendor/') ||
      pathname === '/favicon.ico';

    if (!isPublicPath) {
      const sess = getAuthenticatedSession(req);
      if (!sess) {
        if (pathname.startsWith('/api/')) {
          return sendJSON(res, 401, { success: false, error: 'Autenticação necessária.' });
        }
        res.writeHead(302, { Location: `/login.html?next=${encodeURIComponent(req.url || '/')}` });
        return res.end();
      }
    }
  }

  if (pathname.startsWith('/api/')) {
    try {
      // 0. Demo Mode status & public sandbox guardrails
      if (pathname === '/api/demo/status' && req.method === 'GET') {
        return sendJSON(res, 200, { success: true, demoMode: DEMO_MODE });
      }

      if (DEMO_MODE) {
        const DEMO_BLOCKED_PATHS = [
          '/api/export/publish-s3',
          '/api/lake/setup-html-bucket',
          '/api/lake/save-manual-parquet',
          '/api/lake/validate-formula',
          '/api/governance/dashboard-auth',
          '/api/governance/send-email',
          '/api/governance/groups/create',
          '/api/governance/groups/delete',
          '/api/governance/users/create',
          '/api/governance/users/update',
          '/api/governance/users/reset-password',
          '/api/governance/access/create',
          '/api/governance/access/update-status',
          '/api/governance/access/grant-bulk'
        ];
        if (DEMO_BLOCKED_PATHS.includes(pathname)) {
          return sendJSON(res, 200, {
            success: false,
            demoBlocked: true,
            error: '🧪 Modo Demo Público: ações de escrita na AWS (S3 / DynamoDB / SES) e fórmulas SQL livres ficam bloqueadas por segurança. Você pode testar o Schema DuckDB, Gerar Contexto p/ IA Externa, Colar HTML Pronto, IA Copilot (com sua API Key da sessão) e Baixar .html!'
          });
        }
        if (pathname === '/api/lake/buckets' && req.method === 'GET') {
          return sendJSON(res, 200, {
            success: true,
            buckets: ['demo-lakehouse-aws'],
            currentBucket: 'demo-lakehouse-aws',
            awsConfigured: true,
            demoMode: true
          });
        }
        if (pathname === '/api/lake/browse') {
          let prefix = '';
          if (req.method === 'POST') {
            const body = await parseBody(req);
            prefix = String(body.prefix || '');
          } else {
            prefix = String(parsedUrl.searchParams.get('prefix') || '');
          }
          const folders = prefix === '' ? [
            { name: 'futebol', prefix: 'futebol/' },
            { name: 'vendas', prefix: 'vendas/' }
          ] : [];
          const files = DEMO_VIRTUAL_FILES
            .filter(f => (prefix === '' ? false : f.folder === prefix))
            .map(f => {
              const fp = path.join(DEMO_DATA_DIR, f.name);
              const sz = fs.existsSync(fp) ? fs.statSync(fp).size : 0;
              return {
                name: f.name,
                key: f.key,
                format: 'parquet',
                path: `s3://demo-lakehouse-aws/${f.key}`,
                size: (sz / 1024).toFixed(1) + ' KB',
                isParquet: true,
                isS3: true
              };
            });
          return sendJSON(res, 200, {
            success: true,
            bucket: 'demo-lakehouse-aws',
            prefix,
            folders,
            files,
            demoMode: true
          });
        }
        if (pathname === '/api/governance/state' && req.method === 'GET') {
          return sendJSON(res, 200, getDemoGovernanceState());
        }
        if (pathname === '/api/governance/preview' && req.method === 'GET') {
          const demoDashFile = path.join(PUBLIC_DIR, 'dash-brasileirao-2026.html');
          if (fs.existsSync(demoDashFile)) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
            return res.end(fs.readFileSync(demoDashFile, 'utf8'));
          }
        }
        if (pathname === '/api/governance/check-ses' && req.method === 'GET') {
          return sendJSON(res, 200, { success: true, configured: false, demoMode: true, message: 'Modo Demo (AWS SES desabilitado)' });
        }
        if (pathname === '/api/governance/check-dynamodb' && req.method === 'POST') {
          return sendJSON(res, 200, { success: true, mode: 'demo-sandbox', demoMode: true, message: 'Modo Demo (DynamoDB somente leitura)' });
        }
      }

      // 1. List Lake Sources
      if (pathname === '/api/lake/sources' && req.method === 'GET') {
        const sources = [];

        if (fs.existsSync(DATA_DIR)) {
          fs.readdirSync(DATA_DIR).forEach(file => {
            const ext = path.extname(file).toLowerCase();
            if (['.parquet', '.csv', '.txt'].includes(ext)) {
              const fullPath = path.join(DATA_DIR, file);
              const stat = fs.statSync(fullPath);
              sources.push({
                name: file,
                key: file,
                format: ext.replace('.', ''),
                path: `data/${file}`,
                fullPath: fullPath.replace(/\\/g, '/'),
                size: (stat.size / 1024).toFixed(1) + ' KB',
                source: 'local_lake',
                isParquet: ext === '.parquet',
                isS3: false
              });
            }
          });
        }

        const dvDashData = path.normalize(path.join(ROOT_DIR, '..', 'dv_dash', 'data'));
        if (fs.existsSync(dvDashData)) {
          fs.readdirSync(dvDashData).forEach(file => {
            const ext = path.extname(file).toLowerCase();
            if (['.parquet', '.csv'].includes(ext)) {
              const fullPath = path.join(dvDashData, file);
              if (!sources.some(s => s.name === file)) {
                const stat = fs.statSync(fullPath);
                sources.push({
                  name: file,
                  key: file,
                  format: ext.replace('.', ''),
                  path: fullPath.replace(/\\/g, '/'),
                  fullPath: fullPath.replace(/\\/g, '/'),
                  size: (stat.size / 1024).toFixed(1) + ' KB',
                  source: 'dv_dash_lake',
                  isParquet: ext === '.parquet',
                  isS3: false
                });
              }
            }
          });
        }

        try {
          const s3Sources = await getS3LakeSources();
          s3Sources.forEach(s => sources.push(s));
        } catch (e) {
          console.warn('S3 list error:', e.message);
        }

        return sendJSON(res, 200, {
          success: true,
          sources,
          awsBucket: ENV.AWS_S3_BUCKET,
          awsConfigured: !!(ENV.AWS_ACCESS_KEY_ID && ENV.AWS_S3_BUCKET)
        });
      }

      // 1.1 List S3 Buckets
      if (pathname === '/api/lake/buckets' && req.method === 'GET') {
        const buckets = await listS3Buckets();
        return sendJSON(res, 200, {
          success: true,
          buckets,
          currentBucket: ENV.AWS_S3_BUCKET || (buckets[0] || 'dsr-flowlake-lakehouse'),
          awsConfigured: !!(ENV.AWS_ACCESS_KEY_ID && ENV.AWS_SECRET_ACCESS_KEY)
        });
      }

      // 1.2 Interactive Browse S3 Lake Folders & Files
      if (pathname === '/api/lake/browse') {
        let bucket = '';
        let prefix = '';
        if (req.method === 'POST') {
          const body = await parseBody(req);
          bucket = body.bucket;
          prefix = body.prefix || '';
        } else {
          bucket = parsedUrl.searchParams.get('bucket');
          prefix = parsedUrl.searchParams.get('prefix') || '';
        }
        bucket = (bucket || ENV.AWS_S3_BUCKET || 'dsr-flowlake-lakehouse').trim();
        const result = await browseS3Lake(bucket, prefix);
        return sendJSON(res, 200, result);
      }

      // 1.3 Setup Dedicated S3 HTML Hosting Bucket
      if (pathname === '/api/lake/setup-html-bucket' && req.method === 'POST') {
        const body = await parseBody(req);
        const result = await setupHtmlHostingBucket(body.bucketName || '');
        return sendJSON(res, 200, result);
      }

      // 2. Dynamic Schema & Compact AI Metadata Extraction
      if (pathname === '/api/lake/schema' && req.method === 'POST') {
        const body = await parseBody(req);
        const rawSource = body.sourcePath || 's3://dsr-flowlake-lakehouse/vendas/analise_estoque.parquet';
        const calculatedFields = body.calculatedFields || [];
        const meta = await extractMetadataSchema(rawSource, calculatedFields);
        return sendJSON(res, 200, { success: true, ...meta });
      }

      // 3. Validate Calculated Field Formula
      if (pathname === '/api/lake/validate-formula' && req.method === 'POST') {
        const body = await parseBody(req);
        const sourcePath = normalizeSourcePath(body.sourcePath);
        const formula = body.formula || '0';
        const name = (body.name || 'calc_col').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
        const calculatedFields = body.calculatedFields || [];
        const tableExpr = getTableReadSql(sourcePath, calculatedFields);

        const testSql = `SELECT (${formula}) AS "${name}" FROM ${tableExpr} LIMIT 3;`;
        try {
          const testRows = await runDuckDB(testSql);
          const sampleValues = Array.isArray(testRows) ? testRows.map(r => r[name]) : [];
          return sendJSON(res, 200, {
            success: true,
            name,
            formula,
            sampleValues
          });
        } catch (err) {
          return sendJSON(res, 200, {
            success: false,
            error: err.message
          });
        }
      }

      // 4. Save Manual Data -> Parquet
      if (pathname === '/api/lake/save-manual-parquet' && req.method === 'POST') {
        const body = await parseBody(req);
        const rawData = body.data;
        const rawName = (body.name || `manual_${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
        const filename = `${rawName}.parquet`;
        const uploadS3 = body.uploadToS3 !== false;

        const targetParquetPath = path.join(DATA_DIR, filename).replace(/\\/g, '/');

        let tempFile = '';
        if (typeof rawData === 'string') {
          tempFile = path.join(DATA_DIR, `_temp_${Date.now()}.csv`).replace(/\\/g, '/');
          fs.writeFileSync(tempFile, rawData, 'utf8');
          await runDuckDB(`COPY (SELECT * FROM read_csv_auto('${tempFile}')) TO '${targetParquetPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);
        } else if (Array.isArray(rawData)) {
          tempFile = path.join(DATA_DIR, `_temp_${Date.now()}.json`).replace(/\\/g, '/');
          fs.writeFileSync(tempFile, JSON.stringify(rawData), 'utf8');
          await runDuckDB(`COPY (SELECT * FROM read_json_auto('${tempFile}')) TO '${targetParquetPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);
        } else {
          return sendJSON(res, 400, { success: false, error: 'Dados inválidos. Envie CSV ou array JSON.' });
        }

        if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
        const stat = fs.statSync(targetParquetPath);

        let s3Path = null;
        if (uploadS3 && ENV.AWS_S3_BUCKET && ENV.AWS_ACCESS_KEY_ID) {
          try {
            const s3Key = `manual/${filename}`;
            s3Path = await uploadToS3(targetParquetPath, s3Key);
          } catch (e) {
            console.warn('Upload to S3 failed, keeping local parquet:', e.message);
          }
        }

        cachedS3Sources = null;

        return sendJSON(res, 200, {
          success: true,
          message: 'Dados salvos com sucesso em formato Parquet no Lake!',
          parquet: {
            name: filename,
            path: s3Path || `data/${filename}`,
            fullPath: s3Path || targetParquetPath,
            size: (stat.size / 1024).toFixed(1) + ' KB',
            isS3: !!s3Path,
            format: 'parquet'
          }
        });
      }

      // =====================================================================
      // WIDGET & FILTER QUERY APIS (WITH CALCULATED FIELDS & FILTERS)
      // =====================================================================

      // 4.1 Distinct Values for Dashboard Filter
      if (pathname === '/api/widget/filter-options' && req.method === 'POST') {
        const body = await parseBody(req);
        const sourcePath = normalizeSourcePath(body.sourcePath);
        const calculatedFields = body.calculatedFields || [];
        const tableExpr = getTableReadSql(sourcePath, calculatedFields);
        const field = sanitizeCol(body.field);
        if (!field) return sendJSON(res, 400, { success: false, error: 'Campo de filtro inválido' });

        const sql = `SELECT DISTINCT CAST("${field}" AS VARCHAR) AS val FROM ${tableExpr} WHERE "${field}" IS NOT NULL AND CAST("${field}" AS VARCHAR) != '' ORDER BY val ASC LIMIT 120;`;
        const rows = await runDuckDB(sql);
        const values = (Array.isArray(rows) ? rows : []).map(r => r.val);
        return sendJSON(res, 200, { success: true, field, values });
      }

      // 5. Query Single KPI Widget
      if (pathname === '/api/widget/query-kpi' && req.method === 'POST') {
        const body = await parseBody(req);
        const sourcePath = normalizeSourcePath(body.sourcePath);
        const tableExpr = getTableReadSql(sourcePath, body.calculatedFields || []);
        const result = await executeKpiQuery(tableExpr, body, body.filters || null);
        return sendJSON(res, 200, result);
      }

      // 6. Query Chart Widget
      if (pathname === '/api/widget/query-chart' && req.method === 'POST') {
        const body = await parseBody(req);
        const sourcePath = normalizeSourcePath(body.sourcePath);
        const tableExpr = getTableReadSql(sourcePath, body.calculatedFields || []);
        const result = await executeChartQuery(tableExpr, body, body.filters || null);
        return sendJSON(res, 200, result);
      }

      // 7. Query Table Widget
      if (pathname === '/api/widget/query-table' && req.method === 'POST') {
        const body = await parseBody(req);
        const sourcePath = normalizeSourcePath(body.sourcePath);
        const tableExpr = getTableReadSql(sourcePath, body.calculatedFields || []);
        const result = await executeTableQuery(tableExpr, body, body.filters || null);
        return sendJSON(res, 200, result);
      }

      // =====================================================================
      // AI AGENT APIS (USER-CONFIGURABLE MODEL + METADATA SCHEMA CONTEXT)
      // =====================================================================

      // 8.0 Test User Model & API Key + List Available Models
      if (pathname === '/api/ai/test-connection' && req.method === 'POST') {
        const body = await parseBody(req);
        const { provider, model, apiKey, baseUrl } = body;
        const resp = await callUserLLM({
          provider,
          model,
          apiKey,
          baseUrl,
          systemPrompt: 'Responda apenas com um JSON: {"status":"ok","message":"Conexão ativa"}',
          userPrompt: 'Teste de conexão.',
          expectJson: true
        });
        return sendJSON(res, 200, {
          success: true,
          latencyMs: resp.latencyMs,
          modelUsed: resp.modelUsed,
          reply: resp.data
        });
      }

      if (pathname === '/api/ai/list-models' && req.method === 'POST') {
        const body = await parseBody(req);
        const models = await listAvailableModelsForProvider(body);
        return sendJSON(res, 200, { success: true, models });
      }

      // 8.1 Generate FULL Custom HTML Dashboard with User LLM (Chart.js Only + Pre-Built Official Source Context)
      if (pathname === '/api/ai/generate-dashboard' && req.method === 'POST') {
        const body = await parseBody(req);
        const userPrompt = (body.prompt || 'Monte um dashboard executivo completo').trim();
        const rawSource = body.sourcePath || 's3://dsr-flowlake-lakehouse/vendas/analise_estoque.parquet';
        const calculatedFields = body.calculatedFields || [];
        const aiConfig = body.aiConfig || {};
        const previousHtml = (body.previousHtml || '').trim();
        const allowLocalFallback = body.allowLocalFallback === true;

        if ((!aiConfig.apiKey || !aiConfig.model) && !allowLocalFallback) {
          return sendJSON(res, 200, {
            success: false,
            needsApiKey: true,
            error: 'Informe o Modelo e sua API Key da sessão para que a IA gere o dashboard HTML.'
          });
        }

        const meta = await extractMetadataSchema(rawSource, calculatedFields);
        const colNames = meta.columns.map(c => c.column_name);
        const measureNames = meta.measures.map(m => m.name);
        const dimNames = meta.dimensions.map(d => d.name);

        const pickSafeCol = (candidate, fallbackList) => {
          if (candidate && colNames.includes(candidate)) return candidate;
          return fallbackList[0] || colNames[0];
        };

        let plan = null;
        let usedLlm = false;
        let llmLatencyMs = 0;
        let actualModelUsed = 'local-mode';

        if (aiConfig.apiKey && aiConfig.model) {
          const systemPrompt = `${meta.preparedContextPrompt}

TAREFA:
Gere um Dashboard HTML completo, moderno, responsivo e pronto para rodar, usando EXCLUSIVAMENTE Chart.js v4 para os gráficos e os campos reais do schema acima.
${previousHtml ? 'O usuário está pedindo um ajuste sobre um HTML já gerado — mantenha o que funciona e aplique as mudanças solicitadas.' : ''}

CONECTANDO OS DADOS REAIS (NÃO CHUTE NÚMEROS):
- Em cada KPI no seu HTML, coloque o atributo data-dv-kpi="0", data-dv-kpi="1", etc. no elemento que exibe o número principal (ex: <div class="kpi-val" data-dv-kpi="0">...</div>).
- Em cada gráfico no seu HTML, crie <canvas id="dv_chart_0"></canvas>, <canvas id="dv_chart_1"></canvas>, etc. dentro de um container com altura definida (ex: style="position:relative;height:300px;"). Não escreva script manual de Chart.js com dados falsos — nosso motor injeta os dados reais do DuckDB automaticamente!
- Se o usuário quiser filtros (ou for útil), inclua <div data-dv-filters="true"></div> onde os filtros devem aparecer.
- Se incluir tabela detalhada, coloque <div data-dv-table="0"></div>.
- Exiba a fonte oficial usando "{{OFFICIAL_SOURCE}}".

RESPONDA APENAS COM UM JSON VÁLIDO NESTE FORMATO:
{
  "title": "Título do Dashboard",
  "explanation": "Explicação amigável em português do que foi criado",
  "filters": [
    { "field": "coluna_dimensao", "label": "Rótulo do Filtro" }
  ],
  "kpis": [
    { "title": "Nome do KPI", "field": "coluna_metrica", "agg": "SUM|AVG|COUNT|MAX|MIN", "isRupture": false, "ruptureType": "stock_zero|alert_text|sales_gt_stock", "format": "currency|number|percent", "color": "blue|green|red|purple", "icon": "💰|📦|⚠️|📊" }
  ],
  "charts": [
    { "title": "Título do Gráfico", "type": "bar|horizontal_bar|line|area|doughnut|pie|radar|polarArea|scatter", "xDim": "coluna_dim_ou_data", "yMetric": "coluna_metrica", "yMetric2": null, "agg": "SUM|AVG|COUNT", "limit": 10, "isDate": false, "fullWidth": false }
  ],
  "table": {
    "title": "Detalhamento Analítico",
    "columns": ["col1", "col2", "col3", "col4"],
    "sortCol": "coluna_ordenacao",
    "sortDir": "DESC",
    "ruptureCol": "coluna_estoque_ou_numerica"
  },
  "html": "<!DOCTYPE html><html lang='pt-BR'>... HTML completo com CSS elegante e os placeholders data-dv-kpi, dv_chart_N, data-dv-filters e data-dv-table ...</html>"
}`;
          const llmRes = await callUserLLM({
            provider: aiConfig.provider || 'openai',
            model: aiConfig.model,
            apiKey: aiConfig.apiKey,
            baseUrl: aiConfig.baseUrl,
            systemPrompt,
            userPrompt: previousHtml
              ? `HTML ATUAL:\n${previousHtml.slice(0, 18000)}\n\nAJUSTE SOLICITADO:\n${userPrompt}`
              : `PEDIDO DO USUÁRIO:\n${userPrompt}`,
            expectJson: true
          });
          plan = llmRes.data;
          usedLlm = true;
          llmLatencyMs = llmRes.latencyMs;
          actualModelUsed = llmRes.modelUsed || aiConfig.model;
        } else {
          // Explicit local mode fallback (when allowLocalFallback === true)
          const sCol = colNames.find(c => ['qt_venda', 'venda', 'total_amount', 'valor', 'total'].some(k => c.toLowerCase().includes(k))) || measureNames[0] || colNames[0];
          const stCol = colNames.find(c => ['estoque_saldo', 'saldo', 'estoque'].some(k => c.toLowerCase().includes(k))) || measureNames[1] || sCol;
          const dCol = colNames.find(c => ['categoria', 'category', 'ds_prod', 'produto', 'nome'].some(k => c.toLowerCase().includes(k))) || dimNames[0] || colNames[0];
          const dtCol = meta.dates[0]?.name || null;
          const alertCol = colNames.find(c => c.toLowerCase().includes('alerta') || c.toLowerCase().includes('atencao')) || null;

          plan = {
            title: 'Dashboard Executivo - ' + path.basename(rawSource),
            explanation: 'Dashboard gerado com o modo local usando Chart.js e dados reais da fonte oficial.',
            filters: [
              ...(dCol ? [{ field: dCol, label: dCol }] : []),
              ...(alertCol ? [{ field: alertCol, label: alertCol }] : [])
            ],
            kpis: [
              { title: 'Vendas Totais', field: sCol, agg: 'SUM', isRupture: false, format: 'currency', color: 'blue', icon: '💰' },
              { title: 'Saldo em Estoque', field: stCol, agg: 'SUM', isRupture: false, format: 'number', color: 'green', icon: '📦' },
              { title: 'Itens em Ruptura', field: stCol, agg: 'SUM', isRupture: true, ruptureType: alertCol ? 'alert_text' : 'stock_zero', alertCol, format: 'number', color: 'red', icon: '⚠️' }
            ],
            charts: [
              { title: `Top ${dCol} por ${sCol}`, type: 'bar', xDim: dCol, yMetric: sCol, yMetric2: stCol !== sCol ? stCol : null, agg: 'SUM', limit: 10, fullWidth: false },
              { title: dtCol ? `Evolução (${dtCol})` : `Distribuição por ${dCol}`, type: dtCol ? 'line' : 'doughnut', xDim: dtCol || dCol, yMetric: sCol, isDate: !!dtCol, agg: 'SUM', limit: dtCol ? 12 : 6, fullWidth: false }
            ],
            table: {
              title: 'Detalhamento Analítico',
              columns: colNames.slice(0, 6),
              sortCol: sCol,
              sortDir: 'DESC',
              ruptureCol: stCol
            },
            html: null
          };
        }

        const tableExpr = getTableReadSql(meta.sourcePath, calculatedFields);
        const validatedFilters = (Array.isArray(plan.filters) ? plan.filters : [])
          .filter(f => f && colNames.includes(f.field))
          .slice(0, 4)
          .map((f, i) => ({ id: `flt_${Date.now()}_${i}`, field: f.field, label: f.label || f.field }));

        const validatedKpis = await Promise.all((Array.isArray(plan.kpis) ? plan.kpis : []).slice(0, 8).map(async (k, i) => {
          const kpiCfg = {
            id: `kpi_${Date.now()}_${i}`,
            title: k.title || `KPI ${i + 1}`,
            field: pickSafeCol(k.field, measureNames),
            agg: ['SUM', 'AVG', 'COUNT', 'MAX', 'MIN'].includes((k.agg || '').toUpperCase()) ? k.agg.toUpperCase() : 'SUM',
            isRupture: !!k.isRupture,
            ruptureType: k.ruptureType || 'stock_zero',
            alertCol: k.alertCol && colNames.includes(k.alertCol) ? k.alertCol : colNames.find(c => c.toLowerCase().includes('alerta')) || null,
            format: ['currency', 'number', 'percent'].includes(k.format) ? k.format : 'number',
            color: ['blue', 'green', 'red', 'purple'].includes(k.color) ? k.color : 'blue',
            icon: k.icon || '📊'
          };
          const qRes = await executeKpiQuery(tableExpr, kpiCfg, null);
          return { ...kpiCfg, formattedVal: qRes.formattedVal, rate: qRes.rate };
        }));

        const validatedCharts = await Promise.all((Array.isArray(plan.charts) ? plan.charts : []).slice(0, 8).map(async (c, i) => {
          const chartType = CHARTJS_ALLOWED_TYPES.includes(c.type) ? c.type : 'bar';
          const yM = pickSafeCol(c.yMetric, measureNames);
          const yM2 = c.yMetric2 && colNames.includes(c.yMetric2) && c.yMetric2 !== yM ? c.yMetric2 : null;
          const xD = pickSafeCol(c.xDim, dimNames);
          const chartCfg = {
            id: `chart_${Date.now()}_${i}`,
            title: c.title || `Gráfico ${i + 1}`,
            type: chartType,
            xDim: xD,
            yMetric: yM,
            yMetric2: yM2,
            agg: ['SUM', 'AVG', 'COUNT', 'MAX', 'MIN'].includes((c.agg || '').toUpperCase()) ? c.agg.toUpperCase() : 'SUM',
            limit: Math.min(Math.max(parseInt(c.limit) || 10, 3), 30),
            isDate: !!c.isDate || meta.dates.some(d => d.name === xD),
            fullWidth: !!c.fullWidth
          };
          const qRes = await executeChartQuery(tableExpr, chartCfg, null);
          return { ...chartCfg, chartData: qRes.chartData };
        }));

        let validatedTable = null;
        if (plan.table) {
          const tCols = (Array.isArray(plan.table.columns) ? plan.table.columns : []).filter(c => colNames.includes(c));
          const finalCols = tCols.length > 0 ? tCols : colNames.slice(0, 6);
          const tableCfg = {
            id: `table_${Date.now()}`,
            title: plan.table.title || 'Detalhamento Analítico',
            columns: finalCols,
            sortCol: finalCols.includes(plan.table.sortCol) ? plan.table.sortCol : finalCols[0],
            sortDir: plan.table.sortDir === 'ASC' ? 'ASC' : 'DESC',
            ruptureCol: pickSafeCol(plan.table.ruptureCol, measureNames)
          };
          const tRes = await executeTableQuery(tableExpr, tableCfg, null);
          validatedTable = { ...tableCfg, rows: tRes.rows };
        }

        const interactiveCube = await buildInteractiveDataPayload(tableExpr, colNames, {
          filters: validatedFilters,
          kpis: validatedKpis,
          charts: validatedCharts,
          table: validatedTable
        });

        let finalHtml = '';
        if (plan.html && typeof plan.html === 'string' && plan.html.includes('<')) {
          finalHtml = hydrateConvertedHtmlTemplate(plan.html, {
            officialSource: meta.officialSource,
            kpis: validatedKpis,
            charts: validatedCharts,
            table: validatedTable,
            filters: validatedFilters,
            interactiveCube
          });
        } else {
          finalHtml = buildCompleteStandaloneHtml({
            title: plan.title || 'Dashboard Executivo - DV Dash',
            theme: body.theme || 'dark-executive',
            sourcePath: meta.officialSource,
            widgetsData: {
              kpis: validatedKpis,
              charts: validatedCharts,
              table: validatedTable,
              filters: validatedFilters,
              interactiveCube
            }
          });
        }

        const filename = `ai_dash_${Date.now()}.html`;
        const filePath = path.join(GENERATED_DIR, filename);
        fs.writeFileSync(filePath, finalHtml, 'utf8');

        return sendJSON(res, 200, {
          success: true,
          usedLlm,
          model: actualModelUsed,
          latencyMs: llmLatencyMs,
          officialSource: meta.officialSource,
          title: plan.title || 'Dashboard Gerado por IA',
          explanation: plan.explanation || 'Dashboard HTML gerado com Chart.js conectado à fonte oficial!',
          filename,
          url: `/generated/${filename}`,
          html: finalHtml,
          dataPayload: {
            officialSource: meta.officialSource,
            kpis: validatedKpis,
            charts: validatedCharts,
            table: validatedTable,
            filters: validatedFilters,
            interactiveCube
          },
          dashboard: {
            filters: validatedFilters,
            kpis: validatedKpis,
            charts: validatedCharts,
            table: validatedTable
          }
        });
      }

      // 8.2 AI Prompt-Driven Single Widget / Filter / Calculated Field Generator
      if (pathname === '/api/ai/generate-widget' && req.method === 'POST') {
        const body = await parseBody(req);
        const rawPrompt = (body.prompt || '').trim();
        const prompt = rawPrompt.toLowerCase();
        const rawSource = body.sourcePath || 's3://dsr-flowlake-lakehouse/vendas/analise_estoque.parquet';
        const calculatedFields = body.calculatedFields || [];
        const aiConfig = body.aiConfig || {};

        const meta = await extractMetadataSchema(rawSource, calculatedFields);
        const schemaRows = meta.columns;
        const colNames = schemaRows.map(c => c.column_name);
        const measureNames = meta.measures.map(m => m.name);
        const dimNames = meta.dimensions.map(d => d.name);

        // Try User LLM first if API key is provided
        if (aiConfig.apiKey && aiConfig.model && rawPrompt) {
          const systemPrompt = `Você é um Copilot de BI especialista em Chart.js e DuckDB SQL.
Com base EXCLUSIVAMENTE no SCHEMA JSON da fonte "${meta.officialSource}", converta o pedido do usuário em UM ÚNICO bloco para adicionar ao dashboard.
Tipos Chart.js permitidos: ${CHARTJS_ALLOWED_TYPES.join(', ')}.
Responda APENAS com JSON em um destes formatos:
1) Gráfico: {"action":"add_widget","widgetType":"chart","explanation":"...","widgetConfig":{"title":"...","type":"bar|horizontal_bar|line|area|doughnut|pie|radar|polarArea|scatter","xDim":"col_dim","yMetric":"col_num","yMetric2":null,"agg":"SUM|AVG|COUNT","limit":10,"isDate":false,"fullWidth":false}}
2) KPI: {"action":"add_widget","widgetType":"kpi","explanation":"...","widgetConfig":{"title":"...","field":"col","agg":"SUM|AVG|COUNT","isRupture":false,"ruptureType":"stock_zero|alert_text","format":"currency|number|percent","color":"blue|green|red|purple","icon":"💰"}}
3) Tabela: {"action":"add_widget","widgetType":"table","explanation":"...","widgetConfig":{"title":"...","columns":["col1","col2"],"sortCol":"col1","sortDir":"DESC","ruptureCol":"col_num"}}
4) Filtro: {"action":"add_filter","explanation":"...","filterConfig":{"field":"col_dim","label":"Rótulo"}}
5) Campo Calculado DuckDB SQL: {"action":"add_calc_field","explanation":"...","calcField":{"name":"nome_sem_espacos","label":"Rótulo","formula":"expressão DuckDB SQL válida usando as colunas do schema"}}`;

          const llmRes = await callUserLLM({
            provider: aiConfig.provider || 'openai',
            model: aiConfig.model,
            apiKey: aiConfig.apiKey,
            baseUrl: aiConfig.baseUrl,
            systemPrompt,
            userPrompt: `METADADOS:\n${JSON.stringify(meta.aiMetadata)}\n\nPEDIDO:\n${rawPrompt}`,
            expectJson: true
          });
          const out = llmRes.data || {};
          if (out.action === 'add_calc_field' && out.calcField) {
            return sendJSON(res, 200, { success: true, usedLlm: true, ...out });
          }
          if (out.action === 'add_filter' && out.filterConfig && colNames.includes(out.filterConfig.field)) {
            return sendJSON(res, 200, {
              success: true,
              usedLlm: true,
              action: 'add_filter',
              filterConfig: { id: `flt_${Date.now()}`, field: out.filterConfig.field, label: out.filterConfig.label || out.filterConfig.field },
              explanation: out.explanation || `Filtro criado para "${out.filterConfig.field}".`
            });
          }
          if (out.action === 'add_widget' && out.widgetConfig) {
            const cfg = out.widgetConfig;
            if (out.widgetType === 'chart') {
              cfg.id = `chart_${Date.now()}`;
              cfg.type = CHARTJS_ALLOWED_TYPES.includes(cfg.type) ? cfg.type : 'bar';
              cfg.xDim = colNames.includes(cfg.xDim) ? cfg.xDim : (dimNames[0] || colNames[0]);
              cfg.yMetric = colNames.includes(cfg.yMetric) ? cfg.yMetric : (measureNames[0] || colNames[0]);
              cfg.yMetric2 = (cfg.yMetric2 && colNames.includes(cfg.yMetric2)) ? cfg.yMetric2 : null;
              cfg.limit = parseInt(cfg.limit) || 10;
              cfg.agg = (cfg.agg || 'SUM').toUpperCase();
            } else if (out.widgetType === 'kpi') {
              cfg.id = `kpi_${Date.now()}`;
              cfg.field = colNames.includes(cfg.field) ? cfg.field : (measureNames[0] || colNames[0]);
              cfg.formattedVal = '...';
            } else if (out.widgetType === 'table') {
              cfg.id = `table_${Date.now()}`;
              const safeCols = (cfg.columns || []).filter(c => colNames.includes(c));
              cfg.columns = safeCols.length > 0 ? safeCols : colNames.slice(0, 5);
              cfg.sortCol = colNames.includes(cfg.sortCol) ? cfg.sortCol : cfg.columns[0];
              cfg.ruptureCol = colNames.includes(cfg.ruptureCol) ? cfg.ruptureCol : (measureNames[0] || colNames[0]);
              cfg.rows = [];
            }
            return sendJSON(res, 200, { success: true, usedLlm: true, ...out });
          }
        }

        // Heuristic fallback when no API key is configured
        const isCalcFieldPrompt = ['campo calculado', 'calcular', 'formula', 'fórmula', 'margem', 'cobertura', 'giro'].some(k => prompt.includes(k)) ||
                                  prompt.includes('=') || prompt.includes('/') || prompt.includes('*');

        if (isCalcFieldPrompt && (prompt.includes('campo') || prompt.includes('calculado') || prompt.includes('margem') || prompt.includes('giro') || prompt.includes('cobertura'))) {
          let name = 'campo_calc_' + Date.now();
          let label = 'Campo Calculado';
          let formula = '0';

          const salesCol = colNames.find(c => ['venda', 'total_amount', 'qt_venda'].some(k => c.toLowerCase().includes(k))) || colNames[0];
          const stockCol = colNames.find(c => ['saldo', 'estoque_saldo', 'estoque'].some(k => c.toLowerCase().includes(k))) || colNames[1] || salesCol;
          const initStock = colNames.find(c => c.toLowerCase().includes('inicial')) || stockCol;

          if (prompt.includes('giro')) {
            name = 'giro_estoque';
            label = 'Giro de Estoque';
            formula = `ROUND(COALESCE(TRY_CAST("${salesCol}" AS DOUBLE) / NULLIF(TRY_CAST("${initStock}" AS DOUBLE), 0), 0), 2)`;
          } else if (prompt.includes('cobertura') || prompt.includes('dias')) {
            name = 'cobertura_dias';
            label = 'Cobertura em Dias';
            formula = `ROUND(COALESCE(TRY_CAST("${stockCol}" AS DOUBLE) / NULLIF(TRY_CAST("${salesCol}" AS DOUBLE) / 30.0, 0), 0), 1)`;
          } else if (prompt.includes('margem')) {
            name = 'margem_lucro';
            label = 'Margem de Lucro (%)';
            formula = `ROUND(COALESCE((TRY_CAST("${salesCol}" AS DOUBLE) - 10) / NULLIF(TRY_CAST("${salesCol}" AS DOUBLE), 0) * 100, 0), 1)`;
          } else if (prompt.includes('ruptura') || prompt.includes('falta')) {
            name = 'flag_ruptura';
            label = 'Flag de Ruptura (0/1)';
            formula = `CASE WHEN COALESCE(TRY_CAST("${stockCol}" AS DOUBLE), 0) <= 0 THEN 1 ELSE 0 END`;
          } else {
            name = 'calc_' + prompt.replace(/[^a-z0-9]/g, '_').substring(0, 15);
            label = 'Cálculo Customizado';
            formula = `ROUND(COALESCE(TRY_CAST("${salesCol}" AS DOUBLE) * 1.0, 0), 2)`;
          }

          return sendJSON(res, 200, {
            success: true,
            action: 'add_calc_field',
            calcField: { name, label, formula },
            explanation: `Criei o campo calculado "${label}" com a fórmula: ${formula}`
          });
        }

        const matchedCols = colNames.filter(c => prompt.includes(c.toLowerCase()));
        if (prompt.includes('filtro') || prompt.includes('segmenta')) {
          const fltCol = matchedCols[0] || dimNames[0] || colNames[0];
          return sendJSON(res, 200, {
            success: true,
            action: 'add_filter',
            filterConfig: { id: `flt_${Date.now()}`, field: fltCol, label: fltCol },
            explanation: `Adicionei o filtro interativo por "${fltCol}".`
          });
        }

        const isChart = ['grafico', 'gráfico', 'barras', 'linha', 'rosca', 'pizza', 'donut', 'radar', 'polar', 'dispersao', 'scatter', 'evolucao', 'distribuicao', 'comparar', 'ranking'].some(k => prompt.includes(k));
        const isTable = ['tabela', 'grid', 'detalhamento', 'relatorio', 'lista'].some(k => prompt.includes(k));
        const isKpi = ['kpi', 'card', 'indicador', 'total', 'soma', 'taxa'].some(k => prompt.includes(k));

        const salesCol = matchedCols.find(c => ['venda', 'total_amount', 'qt_venda', 'total_categoria', 'total_geral'].some(k => c.toLowerCase().includes(k))) ||
                         colNames.find(c => ['venda', 'total_amount', 'qt_venda', 'total_categoria', 'total_geral', 'total', 'valor', 'amount', 'pct'].some(k => c.toLowerCase().includes(k))) ||
                         measureNames[0] || colNames[0];
        const stockCol = matchedCols.find(c => ['saldo', 'estoque_saldo', 'estoque', 'stock'].some(k => c.toLowerCase().includes(k))) ||
                         colNames.find(c => ['saldo', 'estoque_saldo', 'estoque', 'stock'].some(k => c.toLowerCase().includes(k))) ||
                         measureNames[1] || salesCol;
        const dimCol = matchedCols.find(c => dimNames.includes(c)) ||
                       colNames.find(c => ['category', 'categoria', 'ds_prod', 'nome', 'produto', 'channel', 'item'].some(k => c.toLowerCase().includes(k))) ||
                       dimNames[0] || colNames[0];

        if (isTable) {
          const selectedCols = matchedCols.length >= 2 ? matchedCols : colNames.slice(0, 5);
          return sendJSON(res, 200, {
            success: true,
            action: 'add_widget',
            widgetType: 'table',
            widgetConfig: {
              id: `table_${Date.now()}`,
              title: 'Tabela: ' + (rawPrompt.length > 25 ? rawPrompt.substring(0, 25) + '...' : rawPrompt),
              columns: selectedCols,
              sortCol: selectedCols[0],
              sortDir: 'DESC',
              ruptureCol: stockCol,
              rows: []
            },
            explanation: `Configurei uma Tabela Analítica com as colunas [${selectedCols.join(', ')}] ordenada por ${selectedCols[0]}.`
          });
        }

        if (isKpi || (!isChart && !isTable && prompt.includes('kpi'))) {
          const isRup = prompt.includes('ruptura') || prompt.includes('falta') || prompt.includes('zerado');
          const kpiField = isRup ? stockCol : salesCol;
          return sendJSON(res, 200, {
            success: true,
            action: 'add_widget',
            widgetType: 'kpi',
            widgetConfig: {
              id: `kpi_${Date.now()}`,
              title: isRup ? 'Itens em Ruptura' : 'Total ' + kpiField,
              field: kpiField,
              agg: 'SUM',
              isRupture: isRup,
              ruptureType: 'stock_zero',
              format: isRup ? 'number' : (salesCol === kpiField ? 'currency' : 'number'),
              color: isRup ? 'red' : 'blue',
              icon: isRup ? '⚠️' : '💰',
              formattedVal: '...'
            },
            explanation: `Criei o Card de KPI para "${kpiField}" ${isRup ? 'com regra de ruptura' : 'com formatação numérica'}.`
          });
        }

        let chartType = 'bar';
        if (prompt.includes('rosca') || prompt.includes('donut')) chartType = 'doughnut';
        else if (prompt.includes('pizza') || prompt.includes('pie')) chartType = 'pie';
        else if (prompt.includes('polar')) chartType = 'polarArea';
        else if (prompt.includes('radar')) chartType = 'radar';
        else if (prompt.includes('scatter') || prompt.includes('dispers')) chartType = 'scatter';
        else if (prompt.includes('horizontal') || prompt.includes('ranking')) chartType = 'horizontal_bar';
        else if (prompt.includes('area') || prompt.includes('área')) chartType = 'area';
        else if (prompt.includes('linha') || prompt.includes('evolucao') || prompt.includes('tempo')) chartType = 'line';

        const wantsComparison = prompt.includes('comparar') || (prompt.includes('estoque') && prompt.includes('venda'));

        return sendJSON(res, 200, {
          success: true,
          action: 'add_widget',
          widgetType: 'chart',
          widgetConfig: {
            id: `chart_${Date.now()}`,
            title: `Gráfico: ${dimCol} por ${salesCol}`,
            type: chartType,
            xDim: dimCol,
            yMetric: salesCol,
            yMetric2: (wantsComparison && stockCol !== salesCol) ? stockCol : null,
            agg: 'SUM',
            limit: 10
          },
          explanation: `Criei um Gráfico de ${chartType.toUpperCase()} agrupando por "${dimCol}" com a métrica "${salesCol}".`
        });
      }

      // 8.3 Convert Pasted Existing HTML -> Bind to Official Source + Chart.js
      if (pathname === '/api/ai/convert-html' && req.method === 'POST') {
        const body = await parseBody(req);
        const pastedHtml = (body.html || '').trim();
        const instruction = (body.instruction || 'Adapte este HTML para usar os campos da fonte oficial com Chart.js e dados reais.').trim();
        const rawSource = body.sourcePath;
        const calculatedFields = body.calculatedFields || [];
        const aiConfig = body.aiConfig || {};

        if (!rawSource) {
          return sendJSON(res, 400, { success: false, error: 'Selecione e aponte uma fonte de dados antes de converter o HTML.' });
        }
        if (!pastedHtml) {
          return sendJSON(res, 400, { success: false, error: 'Cole o código HTML que deseja converter.' });
        }

        const meta = await extractMetadataSchema(rawSource, calculatedFields);
        const colNames = meta.columns.map(c => c.column_name);
        const measureNames = meta.measures.map(m => m.name);
        const dimNames = meta.dimensions.map(d => d.name);

        let conversion = null;
        let usedLlm = false;

        if (aiConfig.apiKey && aiConfig.model) {
          const systemPrompt = `Você é um Especialista em Engenharia de Dashboards HTML & Chart.js.
O usuário colou um código HTML existente e apontou para a fonte oficial "${meta.officialSource}".
Sua tarefa é converter/adaptar esse HTML mantendo o visual/layout original do usuário, substituindo os blocos estáticos por placeholders dinâmicos do nosso motor Chart.js + DuckDB usando APENAS colunas válidas do SCHEMA fornecido.

REGRAS:
1. Use EXCLUSIVAMENTE colunas existentes no SCHEMA JSON.
2. Gráficos devem usar Chart.js (${CHARTJS_ALLOWED_TYPES.join(', ')}).
3. No "htmlTemplate", preserve o CSS e estrutura do HTML colado, mas:
   - Nos valores dos KPIs, coloque atributo data-dv-kpi="0", data-dv-kpi="1", etc. (e opcionalmente data-dv-kpi-title="0" no título).
   - Nos containers dos gráficos, use <canvas id="dv_chart_0"></canvas>, <canvas id="dv_chart_1"></canvas>, etc. com altura definida no container pai.
   - Se houver tabela, coloque atributo data-dv-table="0" no elemento container/table.
   - Se desejar barra de filtros, coloque <div data-dv-filters="true"></div> no topo.
   - Onde exibir o caminho da fonte no HTML, escreva "{{OFFICIAL_SOURCE}}".
4. Retorne APENAS JSON válido neste formato:
{
  "title": "Título do Dashboard Convertido",
  "summary": "Explicação do que foi adaptado e mapeado",
  "bindings": {
    "filters": [{ "field": "coluna", "label": "Rótulo" }],
    "kpis": [{ "title": "...", "field": "col_num", "agg": "SUM", "format": "currency|number|percent", "isRupture": false }],
    "charts": [{ "title": "...", "type": "bar|horizontal_bar|line|area|doughnut|pie|radar|polarArea", "xDim": "col_dim", "yMetric": "col_num", "yMetric2": null, "agg": "SUM", "limit": 10 }],
    "table": { "title": "...", "columns": ["col1", "col2"], "sortCol": "col1", "sortDir": "DESC", "ruptureCol": "col_num" }
  },
  "htmlTemplate": "<!DOCTYPE html>..."
}`;

          const llmRes = await callUserLLM({
            provider: aiConfig.provider || 'openai',
            model: aiConfig.model,
            apiKey: aiConfig.apiKey,
            baseUrl: aiConfig.baseUrl,
            systemPrompt,
            userPrompt: `FONTE OFICIAL: ${meta.officialSource}\nSCHEMA METADADOS:\n${JSON.stringify(meta.aiMetadata)}\n\nINSTRUÇÃO DO USUÁRIO:\n${instruction}\n\nHTML COLADO PARA CONVERTER:\n${pastedHtml.slice(0, 24000)}`,
            expectJson: true
          });
          conversion = llmRes.data;
          usedLlm = true;
        } else {
          // Fallback without LLM key: detect canvases/KPIs in pasted HTML and bind default columns
          const sCol = measureNames[0] || colNames[0];
          const stCol = measureNames[1] || sCol;
          const dCol = dimNames[0] || colNames[0];
          conversion = {
            title: 'HTML Convertido - ' + path.basename(rawSource),
            summary: 'Conversão automática básica (configure sua API Key para conversão inteligente completa preservando todo seu HTML).',
            bindings: {
              filters: dCol ? [{ field: dCol, label: dCol }] : [],
              kpis: [
                { title: `Total ${sCol}`, field: sCol, agg: 'SUM', format: 'currency', isRupture: false, color: 'blue', icon: '💰' },
                { title: `Total ${stCol}`, field: stCol, agg: 'SUM', format: 'number', isRupture: false, color: 'green', icon: '📦' }
              ],
              charts: [
                { title: `${dCol} por ${sCol}`, type: 'bar', xDim: dCol, yMetric: sCol, agg: 'SUM', limit: 10 }
              ],
              table: { title: 'Dados da Fonte', columns: colNames.slice(0, 5), sortCol: sCol, sortDir: 'DESC', ruptureCol: stCol }
            },
            htmlTemplate: null
          };
        }

        const bindings = conversion.bindings || {};
        const tableExpr = getTableReadSql(meta.sourcePath, calculatedFields);

        const safeKpis = await Promise.all((bindings.kpis || []).map(async (k, i) => {
          const cfg = {
            id: `kpi_${i}`,
            title: k.title || `KPI ${i + 1}`,
            field: colNames.includes(k.field) ? k.field : (measureNames[0] || colNames[0]),
            agg: (k.agg || 'SUM').toUpperCase(),
            format: k.format || 'number',
            isRupture: !!k.isRupture,
            ruptureType: k.ruptureType || 'stock_zero',
            color: k.color || 'blue',
            icon: k.icon || '📊'
          };
          const q = await executeKpiQuery(tableExpr, cfg, null);
          return { ...cfg, formattedVal: q.formattedVal, rate: q.rate };
        }));

        const safeCharts = await Promise.all((bindings.charts || []).map(async (c, i) => {
          const cfg = {
            id: `chart_${i}`,
            title: c.title || `Gráfico ${i + 1}`,
            type: CHARTJS_ALLOWED_TYPES.includes(c.type) ? c.type : 'bar',
            xDim: colNames.includes(c.xDim) ? c.xDim : (dimNames[0] || colNames[0]),
            yMetric: colNames.includes(c.yMetric) ? c.yMetric : (measureNames[0] || colNames[0]),
            yMetric2: (c.yMetric2 && colNames.includes(c.yMetric2)) ? c.yMetric2 : null,
            agg: (c.agg || 'SUM').toUpperCase(),
            limit: parseInt(c.limit) || 10,
            fullWidth: !!c.fullWidth
          };
          const q = await executeChartQuery(tableExpr, cfg, null);
          return { ...cfg, chartData: q.chartData };
        }));

        let safeTable = null;
        if (bindings.table) {
          const tCols = (bindings.table.columns || []).filter(c => colNames.includes(c));
          const finalCols = tCols.length > 0 ? tCols : colNames.slice(0, 5);
          const tCfg = {
            id: 'table_0',
            title: bindings.table.title || 'Detalhamento',
            columns: finalCols,
            sortCol: colNames.includes(bindings.table.sortCol) ? bindings.table.sortCol : finalCols[0],
            sortDir: bindings.table.sortDir === 'ASC' ? 'ASC' : 'DESC',
            ruptureCol: colNames.includes(bindings.table.ruptureCol) ? bindings.table.ruptureCol : (measureNames[0] || colNames[0])
          };
          const q = await executeTableQuery(tableExpr, tCfg, null);
          safeTable = { ...tCfg, rows: q.rows };
        }

        const safeFilters = (bindings.filters || [])
          .filter(f => f && colNames.includes(f.field))
          .slice(0, 4)
          .map((f, i) => ({ id: `flt_${i}`, field: f.field, label: f.label || f.field }));

        // Query interactive rows for client-side filtering if filters exist
        const interactiveCube = await buildInteractiveDataPayload(tableExpr, colNames, {
          filters: safeFilters,
          kpis: safeKpis,
          charts: safeCharts,
          table: safeTable
        });

        let finalHtml = '';
        if (conversion.htmlTemplate && conversion.htmlTemplate.includes('<')) {
          finalHtml = hydrateConvertedHtmlTemplate(conversion.htmlTemplate, {
            officialSource: meta.officialSource,
            kpis: safeKpis,
            charts: safeCharts,
            table: safeTable,
            filters: safeFilters,
            interactiveCube
          });
        } else {
          finalHtml = buildCompleteStandaloneHtml({
            title: conversion.title || 'Dashboard Convertido',
            theme: 'dark-executive',
            sourcePath: meta.officialSource,
            widgetsData: {
              kpis: safeKpis,
              charts: safeCharts,
              table: safeTable,
              filters: safeFilters,
              interactiveCube
            }
          });
        }

        const filename = `converted_${Date.now()}.html`;
        const filePath = path.join(GENERATED_DIR, filename);
        fs.writeFileSync(filePath, finalHtml, 'utf8');

        return sendJSON(res, 200, {
          success: true,
          usedLlm,
          filename,
          url: `/generated/${filename}`,
          html: finalHtml,
          summary: conversion.summary || 'HTML convertido e conectado à fonte oficial.',
          officialSource: meta.officialSource,
          dashboard: { filters: safeFilters, kpis: safeKpis, charts: safeCharts, table: safeTable }
        });
      }

      // 8b. Import External AI HTML (Paste Ready HTML + Inject Live DuckDB Data & RLS Bridge)
      if (pathname === '/api/dash/import-external-html' && req.method === 'POST') {
        const body = await parseBody(req);
        let rawHtml = String(body.html || '').trim();
        const rawSource = String(body.sourcePath || '').trim();
        const calculatedFields = Array.isArray(body.calculatedFields) ? body.calculatedFields : [];
        const injectData = body.injectData !== false;

        // Strip markdown code fences if user copied ```html ... ``` directly from an external AI
        const fenceMatch = rawHtml.match(/^```(?:html|htm)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
        if (fenceMatch) rawHtml = fenceMatch[1].trim();

        if (!rawHtml || !rawHtml.includes('<')) {
          return sendJSON(res, 400, { success: false, error: 'Cole um código HTML válido (ex: <!DOCTYPE html><html>...</html>).' });
        }

        // Extract <title> from pasted HTML if user didn't provide one
        const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const extractedTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
        const finalTitle = String(body.title || extractedTitle || 'Dashboard HTML Externo - DV Dash').trim();

        let finalHtml = rawHtml;
        if (rawSource) {
          finalHtml = finalHtml.replace(/\{\{OFFICIAL_SOURCE\}\}/g, rawSource);
        }

        let rowCount = 0;
        let injectedData = false;
        let interactiveCube = null;

        if (injectData && rawSource) {
          try {
            const normPath = normalizeSourcePath(rawSource);
            const tableExpr = getTableReadSql(normPath, calculatedFields);
            const schemaRows = await runDuckDB(`DESCRIBE SELECT * FROM ${tableExpr};`);
            const cols = Array.isArray(schemaRows) ? schemaRows.map(c => c.column_name) : [];
            const rows = await runDuckDB(`SELECT * FROM ${tableExpr} LIMIT 5000;`);
            const safeRows = Array.isArray(rows) ? rows : [];
            rowCount = safeRows.length;
            interactiveCube = {
              source: rawSource,
              totalRows: rowCount,
              columns: cols,
              rows: safeRows
            };

            const safeJsonCube = JSON.stringify(interactiveCube).replace(/<\/script/gi, '<\\/script');
            const safeOfficialSrc = JSON.stringify(rawSource);
            const bridgeScript = `<script id="dv-external-data-bridge">
(function(){
  window.DV_OFFICIAL_SOURCE = ${safeOfficialSrc};
  window.DV_CUBE = ${safeJsonCube};
  function dvGetActiveRlsRule() {
    var ctx = window.DV_USER_CONTEXT;
    if (!ctx) return null;
    if (ctx.rls && ctx.rls.campo && String(ctx.rls.valor !== undefined && ctx.rls.valor !== null ? ctx.rls.valor : '') !== '') return ctx.rls;
    var expr = String(ctx.rls_regra || '').trim();
    if (!expr || expr.toUpperCase() === 'ALL') return null;
    var inM = expr.match(/^([a-zA-Z0-9_]+)\\s+IN\\s*\\((.+)\\)$/i);
    if (inM) return { campo: inM[1], operador: 'IN', valor: inM[2] };
    var eqM = expr.match(/^([a-zA-Z0-9_]+)\\s*(=|!=)\\s*['"]?(.+?)['"]?$/);
    if (eqM) return { campo: eqM[1], operador: eqM[2], valor: eqM[3] };
    return null;
  }
  function dvRowMatchesRls(row, rule) {
    if (!rule || !rule.campo) return true;
    if (!(rule.campo in row)) return true;
    var cell = String(row[rule.campo] !== undefined && row[rule.campo] !== null ? row[rule.campo] : '').trim();
    var op = String(rule.operador || '=').toUpperCase();
    var target = String(rule.valor !== undefined && rule.valor !== null ? rule.valor : '').trim();
    if (op === 'IN') {
      var list = target.split(',').map(function(s){ return s.trim().replace(/^['"]|['"]$/g, ''); });
      return list.indexOf(cell) !== -1;
    }
    if (op === '!=') return cell !== target;
    return cell === target;
  }
  function dvComputeRows() {
    var base = (window.DV_CUBE && Array.isArray(window.DV_CUBE.rows)) ? window.DV_CUBE.rows : [];
    var rule = dvGetActiveRlsRule();
    return rule ? base.filter(function(r){ return dvRowMatchesRls(r, rule); }) : base;
  }
  window.DV_GET_DATA = dvComputeRows;
  window.DV_DATA = dvComputeRows();
})();
</script>`;

            const needsChartJs = /\bnew\s+Chart\s*\(/.test(finalHtml) && !/chart(?:\.umd)?(?:\.min)?\.js/i.test(finalHtml);
            const chartCdn = needsChartJs ? '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>\n' : '';
            const injection = `${chartCdn}${bridgeScript}\n`;

            if (/<head[^>]*>/i.test(finalHtml)) {
              finalHtml = finalHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${injection}`);
            } else if (/<html[^>]*>/i.test(finalHtml)) {
              finalHtml = finalHtml.replace(/<html[^>]*>/i, (m) => `${m}\n<head>\n${injection}</head>`);
            } else {
              finalHtml = `${injection}${finalHtml}`;
            }
            injectedData = true;
          } catch (dataErr) {
            console.warn('[import-external-html] Falha ao injetar dados DuckDB (seguindo com HTML puro):', dataErr.message);
          }
        }

        const filename = `external_dash_${Date.now()}.html`;
        const filePath = path.join(GENERATED_DIR, filename);
        fs.writeFileSync(filePath, finalHtml, 'utf8');

        return sendJSON(res, 200, {
          success: true,
          title: finalTitle,
          filename,
          url: `/generated/${filename}`,
          html: finalHtml,
          officialSource: rawSource || 'HTML Externo',
          rowCount,
          injectedData,
          dataPayload: {
            officialSource: rawSource || 'HTML Externo',
            sourcePath: rawSource || '',
            interactiveCube
          }
        });
      }

      // 9. Auto-Configure Layout with AI
      if (pathname === '/api/ai/auto-configure' && req.method === 'POST') {
        const body = await parseBody(req);
        const sourcePath = normalizeSourcePath(body.sourcePath);
        const calculatedFields = body.calculatedFields || [];
        const tableExpr = getTableReadSql(sourcePath, calculatedFields);
        const schemaRows = await runDuckDB(`DESCRIBE SELECT * FROM ${tableExpr};`);

        const colNames = (Array.isArray(schemaRows) ? schemaRows : []).map(c => c.column_name);

        const salesCol = colNames.find(c => ['venda', 'total_amount', 'subtotal', 'qt_venda', 'total_categoria', 'total_geral'].some(k => c.toLowerCase().includes(k))) ||
                         colNames.find(c => ['total', 'valor', 'vl_', 'amount', 'preco', 'price', 'metric', 'pct'].some(k => c.toLowerCase().includes(k))) ||
                         colNames.find(c => schemaRows.some(s => s.column_name === c && ['DOUBLE', 'BIGINT', 'FLOAT', 'INT'].some(t => (s.column_type||'').includes(t)))) ||
                         colNames[0];

        const stockCol = colNames.find(c => ['saldo', 'estoque_saldo', 'estoque', 'stock'].some(k => c.toLowerCase().includes(k))) ||
                         colNames.find(c => c !== salesCol && schemaRows.some(s => s.column_name === c && ['DOUBLE', 'BIGINT', 'FLOAT', 'INT'].some(t => (s.column_type||'').includes(t)))) ||
                         salesCol;

        const lineCol = colNames.find(c => ['category', 'categoria', 'ds_prod', 'nome', 'produto', 'channel', 'item'].some(k => c.toLowerCase().includes(k))) ||
                        colNames.find(c => schemaRows.some(s => s.column_name === c && ['VARCHAR', 'TEXT', 'STRING'].some(t => (s.column_type||'').includes(t)))) ||
                        colNames[0];
        const dateCol = colNames.find(c => ['dt_', 'date', 'data', 'hora', 'created'].some(k => c.toLowerCase().includes(k))) || null;
        const alertCol = colNames.find(c => c.toLowerCase().includes('alerta')) || null;

        const config = {
          kpi1: {
            title: 'Vendas Totais',
            field: salesCol,
            agg: 'SUM',
            isRupture: false,
            format: 'currency',
            color: 'blue',
            icon: '💰'
          },
          kpi2: {
            title: 'Estoque Disponível',
            field: stockCol,
            agg: 'SUM',
            isRupture: false,
            format: 'number',
            color: 'green',
            icon: '📦'
          },
          kpi3: {
            title: 'Itens em Ruptura',
            field: stockCol,
            agg: 'SUM',
            isRupture: true,
            ruptureType: alertCol ? 'alert_text' : 'stock_zero',
            alertCol,
            format: 'number',
            color: 'red',
            icon: '⚠️'
          },
          chart1: {
            title: `Top Itens por Vendas (${lineCol})`,
            type: 'bar',
            xDim: lineCol,
            yMetric: salesCol,
            yMetric2: stockCol !== salesCol ? stockCol : null,
            agg: 'SUM',
            limit: 10
          },
          chart2: {
            title: dateCol ? `Evolução Mensal (${dateCol})` : `Distribuição de Venda`,
            type: dateCol ? 'line' : 'doughnut',
            xDim: dateCol || lineCol,
            yMetric: salesCol,
            isDate: !!dateCol,
            agg: 'SUM',
            limit: dateCol ? 12 : 6
          },
          table: {
            title: 'Detalhamento Analítico',
            columns: colNames.slice(0, 6),
            sortCol: salesCol,
            ruptureCol: stockCol
          }
        };

        return sendJSON(res, 200, {
          success: true,
          detected: { salesCol, stockCol, lineCol, dateCol, alertCol },
          config
        });
      }

      // 10. Export Standalone HTML Dashboard (with interactive client-side filters)
      if (pathname === '/api/export/standalone-html' && req.method === 'POST') {
        const body = await parseBody(req);
        const { title, theme, sourcePath, calculatedFields, layout, widgetsData } = body;

        const normSource = normalizeSourcePath(sourcePath);
        const tableExpr = getTableReadSql(normSource, calculatedFields || []);
        const govStoreForCube = loadGovernanceStore();
        const hasRlsGroups = (govStoreForCube.groups || []).some(g => g.campo);
        let interactiveCube = null;
        if ((widgetsData && Array.isArray(widgetsData.filters) && widgetsData.filters.length > 0) || hasRlsGroups) {
          try {
            const schemaRows = await runDuckDB(`DESCRIBE SELECT * FROM ${tableExpr};`);
            const colNames = (Array.isArray(schemaRows) ? schemaRows : []).map(c => c.column_name);
            interactiveCube = await buildInteractiveDataPayload(tableExpr, colNames, widgetsData || {});
          } catch (e) {
            console.warn('Interactive cube fallback:', e.message);
          }
        }

        const filename = `dashboard_${Date.now()}.html`;
        const filePath = path.join(GENERATED_DIR, filename);

        const fullHtml = buildCompleteStandaloneHtml({
          title: title || 'Dashboard Executivo - DV Dash',
          theme: theme || 'dark-executive',
          sourcePath: sourcePath || 'Lakehouse Parquet',
          layout: layout || 'standard',
          widgetsData: { ...(widgetsData || {}), interactiveCube }
        });

        fs.writeFileSync(filePath, fullHtml, 'utf8');

        return sendJSON(res, 200, {
          success: true,
          filename,
          url: `/generated/${filename}`,
          html: fullHtml
        });
      }

      // 10.1 Publish Dashboard Bundle (Custom Folder Name + Versioning + Optional Auth Gate + Governance Registry)
      if (pathname === '/api/export/publish-s3' && req.method === 'POST') {
        const body = await parseBody(req);
        let htmlContent = body.html || '';
        const folderName = String(body.folderName || `dash_${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
        const dashTitle = body.title || folderName;
        const requireAuth = body.requireAuth !== false;
        const filename = (body.filename && body.filename.endsWith('.html'))
          ? path.basename(body.filename)
          : `${folderName}.html`;
        const filePath = path.join(GENERATED_DIR, filename);

        if (!htmlContent && fs.existsSync(filePath)) {
          htmlContent = fs.readFileSync(filePath, 'utf8');
        } else if (!htmlContent && body.widgetsData) {
          htmlContent = buildCompleteStandaloneHtml({
            title: dashTitle,
            theme: body.theme || 'dark-executive',
            sourcePath: body.sourcePath || 'Lakehouse Parquet',
            layout: body.layout || 'standard',
            widgetsData: body.widgetsData
          });
        }

        if (!htmlContent) {
          return sendJSON(res, 400, { success: false, error: 'Nenhum HTML disponível para publicar.' });
        }

        const previewFilename = `_preview_${folderName}.html`;
        const previewPath = path.join(GENERATED_DIR, previewFilename);
        fs.writeFileSync(filePath, htmlContent, 'utf8');
        fs.writeFileSync(previewPath, htmlContent, 'utf8');

        // Resolve target HTML bucket
        let bucket = body.targetBucket || ENV.AWS_HTML_BUCKET;
        if (!bucket) {
          const setup = await setupHtmlHostingBucket('');
          bucket = setup.bucket;
        }

        const store = loadGovernanceStore();
        const dashKey = `${bucket}/${folderName}`;
        const existingDash = store.dashboards[dashKey];
        const dashKeyHex = existingDash?.dashKeyHex || crypto.randomBytes(32).toString('hex');

        const region = ENV.AWS_REGION || 'us-east-1';
        const expectedHttpsUrl = `https://${bucket}.s3.amazonaws.com/dashboards/${folderName}/index.html`;

        store.dashboards[dashKey] = {
          bucket,
          pasta: folderName,
          dash: dashTitle,
          url: expectedHttpsUrl,
          sourcePath: body.sourcePath || '',
          previewFile: previewFilename,
          dashKeyHex,
          requireAuth,
          createdAt: existingDash?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        // Keep access rows synchronized with updated dash title/url
        store.accesses = store.accesses.map(a =>
          (a.bucket === bucket && a.pasta === folderName)
            ? { ...a, dash: dashTitle, url: expectedHttpsUrl, updatedAt: new Date().toISOString() }
            : a
        );
        saveGovernanceStore(store);

        const accessManifest = buildAccessManifest(bucket, folderName, store);
        const publishedHtml = requireAuth
          ? wrapHtmlWithAuthGate(htmlContent, { dashTitle, bucket, pasta: folderName, dashKeyHex })
          : htmlContent;

        const runtimeJs = `// DV Dash Runtime Loader (S3 Static Hosting Bundle)\nconsole.log('DV Dash loaded from S3 folder:', ${JSON.stringify(folderName)});\n`;
        const dataJson = body.dataPayload || body.widgetsData || { sourcePath: body.sourcePath };

        const pubRes = await publishDashboardBundleToS3({
          htmlContent: publishedHtml,
          runtimeJs,
          dataJson: requireAuth ? { protected: true, folder: folderName, message: 'Dados protegidos por Token' } : dataJson,
          sourcePath: normalizeSourcePath(body.sourcePath),
          folderName,
          accessManifest,
          targetBucket: bucket
        });

        store.dashboards[dashKey].url = pubRes.url;
        saveGovernanceStore(store);
        syncPortalToS3(bucket, store).catch(() => {});

        return sendJSON(res, 200, {
          ...pubRes,
          dash: dashTitle,
          requireAuth,
          updatedExisting: !!existingDash
        });
      }

      // =====================================================================
      // GOVERNANCE & ACCESS TOKEN APIS
      // =====================================================================
      if (pathname === '/api/governance/state' && req.method === 'GET') {
        const store = loadGovernanceStore();
        const htmlBucket = ENV.AWS_HTML_BUCKET || Object.values(store.dashboards || {})[0]?.bucket || '';
        return sendJSON(res, 200, {
          success: true,
          storageMode: store.storageMode,
          dynamoTable: DYNAMO_TABLE_NAME,
          s3Mirror: ENV.AWS_S3_BUCKET ? `s3://${ENV.AWS_S3_BUCKET}/${GOVERNANCE_S3_KEY}` : null,
          portalLocalUrl: '/portal.html',
          portalS3Url: htmlBucket ? `https://${htmlBucket}.s3.amazonaws.com/portal/index.html` : null,
          dashboards: Object.values(store.dashboards || {}).map(d => ({
            bucket: d.bucket,
            pasta: d.pasta,
            dash: d.dash,
            url: d.url,
            sourcePath: d.sourcePath,
            requireAuth: !!d.requireAuth,
            createdAt: d.createdAt,
            updatedAt: d.updatedAt
          })),
          groups: store.groups || [],
          users: (store.users || []).map(u => ({
            id: u.id,
            email_usuario: u.email_usuario,
            nome: u.nome,
            tipo_usuario: u.tipo_usuario || 'EXTERNO',
            grupo: u.grupo || '',
            rls_regra: u.rls_regra || '',
            hasPassword: !!u.senha_hash,
            status: u.status || 'ATIVO',
            createdAt: u.createdAt,
            updatedAt: u.updatedAt
          })),
          accesses: store.accesses || [],
          auditLogs: store.auditLogs || []
        });
      }

      if (pathname === '/api/governance/dashboard-auth' && req.method === 'POST') {
        const body = await parseBody(req);
        const pasta = String(body.pasta || '').trim();
        const requireAuth = body.requireAuth === true;
        if (!pasta) return sendJSON(res, 400, { success: false, error: 'Informe a pasta do dashboard.' });

        const store = loadGovernanceStore();
        const entry = Object.entries(store.dashboards || {}).find(([, d]) => d && d.pasta === pasta);
        if (!entry) return sendJSON(res, 404, { success: false, error: `Dashboard "${pasta}" não encontrado na governança.` });

        const [dashKey, dash] = entry;
        const bucket = dash.bucket || ENV.AWS_HTML_BUCKET;
        if (!dash.dashKeyHex) dash.dashKeyHex = crypto.randomBytes(32).toString('hex');

        // Locate clean (unwrapped) HTML saved locally during publish
        const candidateFiles = [
          dash.previewFile ? path.join(GENERATED_DIR, path.basename(dash.previewFile)) : '',
          path.join(GENERATED_DIR, `_preview_${pasta}.html`),
          path.join(GENERATED_DIR, `${pasta}.html`)
        ].filter(Boolean);
        const cleanHtmlPath = candidateFiles.find(fp => fs.existsSync(fp));
        if (!cleanHtmlPath) {
          return sendJSON(res, 400, {
            success: false,
            error: 'Arquivo HTML local de origem não encontrado para republicar. Republique o dashboard pelo Studio escolhendo o modo desejado.'
          });
        }

        const cleanHtml = fs.readFileSync(cleanHtmlPath, 'utf8');
        dash.requireAuth = requireAuth;
        dash.updatedAt = new Date().toISOString();
        store.dashboards[dashKey] = dash;
        saveGovernanceStore(store);

        const accessManifest = buildAccessManifest(bucket, pasta, store);
        const publishedHtml = requireAuth
          ? wrapHtmlWithAuthGate(cleanHtml, { dashTitle: dash.dash, bucket, pasta, dashKeyHex: dash.dashKeyHex })
          : cleanHtml;

        const runtimeJs = `// DV Dash Runtime Loader (S3 Static Hosting Bundle)\nconsole.log('DV Dash loaded from S3 folder:', ${JSON.stringify(pasta)});\n`;
        const pubRes = await publishDashboardBundleToS3({
          htmlContent: publishedHtml,
          runtimeJs,
          dataJson: requireAuth
            ? { protected: true, folder: pasta, message: 'Dados protegidos por Token' }
            : { protected: false, folder: pasta, publicLink: true, sourcePath: dash.sourcePath || '' },
          sourcePath: '',
          folderName: pasta,
          accessManifest,
          targetBucket: bucket
        });

        dash.url = pubRes.url || dash.url;
        store.dashboards[dashKey] = dash;
        saveGovernanceStore(store);
        syncPortalToS3(bucket, store).catch(() => {});

        return sendJSON(res, 200, {
          success: true,
          pasta,
          dash: dash.dash,
          requireAuth,
          url: dash.url,
          httpsUrl: pubRes.httpsUrl || dash.url,
          websiteUrl: pubRes.websiteUrl || dash.url
        });
      }

      if (pathname === '/api/governance/groups/create' && req.method === 'POST') {
        const body = await parseBody(req);
        const nome = String(body.nome || '').trim();
        if (!nome) return sendJSON(res, 400, { success: false, error: 'Informe o nome da regra / grupo.' });
        const store = loadGovernanceStore();
        const grp = upsertGovernanceGroup(store, {
          nome,
          fonte: body.fonte || '',
          campo: body.campo || '',
          operador: body.operador || '=',
          regra: body.regra ?? '',
          descricao: body.descricao || '',
          rlsRegra: body.rlsRegra || ''
        });
        // Propagate updated RLS fields to accesses linked to this group
        const impactedFolders = new Set();
        (store.accesses || []).forEach(a => {
          if (String(a.grupo || '').toLowerCase() === grp.nome.toLowerCase()) {
            a.grupo = grp.nome;
            a.rls_regra = grp.rlsRegra || '';
            a.rls_fonte = grp.fonte || '';
            a.rls_campo = grp.campo || '';
            a.rls_operador = grp.operador || '=';
            a.rls_valor = grp.regra ?? '';
            impactedFolders.add(`${a.bucket}|||${a.pasta}`);
          }
        });
        saveGovernanceStore(store);
        for (const pair of impactedFolders) {
          const [b, p] = pair.split('|||');
          await syncAccessJsonToS3(b, p, store);
        }
        return sendJSON(res, 200, { success: true, group: grp, groups: store.groups });
      }

      if (pathname === '/api/governance/groups/delete' && req.method === 'POST') {
        const body = await parseBody(req);
        const target = String(body.nome || body.id || '').trim().toLowerCase();
        if (!target) return sendJSON(res, 400, { success: false, error: 'Informe o grupo a excluir.' });
        const store = loadGovernanceStore();
        const removed = (store.groups || []).find(g => String(g.nome || '').toLowerCase() === target || g.id === target);
        store.groups = (store.groups || []).filter(g => String(g.nome || '').toLowerCase() !== target && g.id !== target);

        const impactedFolders = new Set();
        if (removed) {
          (store.accesses || []).forEach(a => {
            if (String(a.grupo || '').toLowerCase() === String(removed.nome || '').toLowerCase()) {
              a.grupo = '';
              a.rls_regra = '';
              a.updatedAt = new Date().toISOString();
              impactedFolders.add(`${a.bucket}|||${a.pasta}`);
            }
          });
        }
        saveGovernanceStore(store);
        for (const pair of impactedFolders) {
          const [b, p] = pair.split('|||');
          await syncAccessJsonToS3(b, p, store);
        }
        return sendJSON(res, 200, { success: true, groups: store.groups, accesses: store.accesses });
      }

      if (pathname === '/api/governance/check-dynamodb' && req.method === 'POST') {
        const status = await checkDynamoDbGovernanceAccess();
        const store = loadGovernanceStore();
        store.dynamoReady = !!status.dynamoReady;
        store.storageMode = status.dynamoReady ? 'dynamodb' : 's3_lakehouse_governance';
        saveGovernanceStore(store);
        let syncedCount = 0;
        if (status.dynamoReady) {
          const syncRes = await syncStoreToDynamoDb(store);
          syncedCount = syncRes.count || 0;
        }
        const sesStatus = await checkSesIdentities();
        return sendJSON(res, 200, { success: true, ...status, syncedCount, sesStatus });
      }

      if (pathname === '/api/governance/access/create' && req.method === 'POST') {
        const body = await parseBody(req);
        const bucket = String(body.bucket || ENV.AWS_HTML_BUCKET || '').trim();
        const pasta = String(body.pasta || '').trim();
        const email = String(body.email_usuario || '').trim().toLowerCase();

        if (!bucket || !pasta || !email) {
          return sendJSON(res, 400, { success: false, error: 'Informe dashboard (bucket/pasta) e o e-mail do usuário.' });
        }

        const store = loadGovernanceStore();
        const dashMeta = store.dashboards[`${bucket}/${pasta}`];
        if (!dashMeta) {
          return sendJSON(res, 404, { success: false, error: `Dashboard ${bucket}/${pasta} não encontrado na governança.` });
        }

        let finalGroupName = String(body.grupo || '').trim();
        let finalRlsRegra = String(body.rlsRegra || '').trim();
        let finalRlsFonte = '', finalRlsCampo = '', finalRlsOp = '=', finalRlsValor = '';
        const newGroupName = String(body.newGroupName || '').trim();
        if (newGroupName) {
          const createdGrp = upsertGovernanceGroup(store, {
            nome: newGroupName,
            fonte: body.newGroupFonte || dashMeta.sourcePath || '',
            campo: body.newGroupCampo || '',
            operador: body.newGroupOperador || '=',
            regra: body.newGroupRegra ?? '',
            rlsRegra: body.newGroupRls || ''
          });
          if (createdGrp) {
            finalGroupName = createdGrp.nome;
            finalRlsRegra = createdGrp.rlsRegra || '';
            finalRlsFonte = createdGrp.fonte || '';
            finalRlsCampo = createdGrp.campo || '';
            finalRlsOp = createdGrp.operador || '=';
            finalRlsValor = createdGrp.regra ?? '';
          }
        } else if (finalGroupName) {
          const matchedGrp = (store.groups || []).find(g => String(g.nome || '').toLowerCase() === finalGroupName.toLowerCase());
          if (matchedGrp) {
            finalGroupName = matchedGrp.nome;
            finalRlsRegra = matchedGrp.rlsRegra || finalRlsRegra;
            finalRlsFonte = matchedGrp.fonte || '';
            finalRlsCampo = matchedGrp.campo || '';
            finalRlsOp = matchedGrp.operador || '=';
            finalRlsValor = matchedGrp.regra ?? '';
          } else {
            const autoGrp = upsertGovernanceGroup(store, { nome: finalGroupName, rlsRegra: finalRlsRegra });
            if (autoGrp) finalGroupName = autoGrp.nome;
          }
        }

        let expDate;
        if (body.customExpiration) {
          expDate = new Date(body.customExpiration);
        } else {
          const hours = Number(body.expiresInHours ?? 168); // default 7 days
          expDate = new Date(Date.now() + hours * 3600 * 1000);
        }

        const token = body.customToken || ('dv_tok_' + crypto.randomBytes(12).toString('hex'));
        const record = {
          id: `acc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          bucket,
          pasta,
          dash: dashMeta.dash || pasta,
          url: dashMeta.url,
          email_usuario: email,
          grupo: finalGroupName,
          rls_regra: finalRlsRegra,
          rls_fonte: finalRlsFonte,
          rls_campo: finalRlsCampo,
          rls_operador: finalRlsOp,
          rls_valor: finalRlsValor,
          token,
          expiracao_token: expDate.toISOString(),
          token_status: 'ATIVO',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        record.token_status = computeTokenStatus(record);

        // Ensure user profile is registered cleanly
        upsertGovernanceUser(store, {
          email_usuario: email,
          grupo: finalGroupName || undefined
        });

        // Replace existing entry for same (bucket, pasta, email) or append
        store.accesses = (store.accesses || []).filter(a => !(a.bucket === bucket && a.pasta === pasta && a.email_usuario === email));
        store.accesses.push(record);
        saveGovernanceStore(store);

        const syncRes = await syncAccessJsonToS3(bucket, pasta, store);
        syncPortalToS3(bucket, store).catch(() => {});

        return sendJSON(res, 200, {
          success: true,
          record,
          groups: store.groups,
          s3Synced: !!syncRes.synced
        });
      }

      if (pathname === '/api/governance/access/update-status' && req.method === 'POST') {
        const body = await parseBody(req);
        const { id, action, renewHours, grupo } = body;
        const store = loadGovernanceStore();
        const idx = (store.accesses || []).findIndex(a => a.id === id);
        if (idx === -1) {
          return sendJSON(res, 404, { success: false, error: 'Registro de acesso não encontrado.' });
        }

        const rec = store.accesses[idx];
        const { bucket, pasta } = rec;

        if (action === 'delete') {
          store.accesses.splice(idx, 1);
        } else if (action === 'revoke') {
          rec.token_status = 'REVOGADO';
          rec.updatedAt = new Date().toISOString();
        } else if (action === 'activate') {
          rec.token_status = 'ATIVO';
          if (Date.parse(rec.expiracao_token) <= Date.now()) {
            rec.expiracao_token = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
          }
          rec.updatedAt = new Date().toISOString();
        } else if (action === 'renew') {
          const hrs = Number(renewHours) || 168;
          rec.expiracao_token = new Date(Date.now() + hrs * 3600 * 1000).toISOString();
          rec.token_status = 'ATIVO';
          rec.updatedAt = new Date().toISOString();
        } else if (action === 'set_group') {
          const targetGrp = String(grupo || '').trim();
          const matchedGrp = targetGrp
            ? (store.groups || []).find(g => String(g.nome || '').toLowerCase() === targetGrp.toLowerCase())
            : null;
          rec.grupo = matchedGrp ? matchedGrp.nome : targetGrp;
          rec.rls_regra = matchedGrp ? (matchedGrp.rlsRegra || '') : '';
          rec.rls_fonte = matchedGrp ? (matchedGrp.fonte || '') : '';
          rec.rls_campo = matchedGrp ? (matchedGrp.campo || '') : '';
          rec.rls_operador = matchedGrp ? (matchedGrp.operador || '=') : '=';
          rec.rls_valor = matchedGrp ? (matchedGrp.regra ?? '') : '';
          rec.updatedAt = new Date().toISOString();
        }

        saveGovernanceStore(store);
        const syncRes = await syncAccessJsonToS3(bucket, pasta, store);
        syncPortalToS3(bucket, store).catch(() => {});

        return sendJSON(res, 200, {
          success: true,
          s3Synced: !!syncRes.synced,
          accesses: store.accesses
        });
      }

      if (pathname === '/api/governance/send-email' && req.method === 'POST') {
        const body = await parseBody(req);
        const { id, method, smtpConfig } = body;
        const store = loadGovernanceStore();
        const rec = (store.accesses || []).find(a => a.id === id);
        if (!rec) {
          return sendJSON(res, 404, { success: false, error: 'Acesso/Token não encontrado.' });
        }

        const expBr = new Date(rec.expiracao_token).toLocaleString('pt-BR');
        const subject = `Acesso ao Dashboard: ${rec.dash} (${rec.pasta})`;
        const textBody = `Olá!\n\nVocê recebeu acesso ao dashboard "${rec.dash}".\n\nURL: ${rec.url}\nE-mail: ${rec.email_usuario}\nToken: ${rec.token}\nVálido até: ${expBr}\nStatus: ${rec.token_status}\n`;
        const htmlBody = `
          <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#0f172a;color:#f8fafc;border-radius:12px;">
            <h2 style="margin-top:0;color:#60a5fa;">🛡️ Convite de Acesso — DV Dash</h2>
            <p>Você recebeu permissão para visualizar o dashboard <strong>${rec.dash}</strong> (pasta <code>${rec.pasta}</code>).</p>
            <div style="background:#1e293b;padding:16px;border-radius:8px;margin:16px 0;font-size:14px;">
              <div><strong>URL do Dashboard:</strong><br><a href="${rec.url}" style="color:#6ee7b7;">${rec.url}</a></div><br>
              <div><strong>Seu E-mail:</strong> ${rec.email_usuario}</div>
              <div><strong>Seu Token:</strong> <code style="background:#020617;padding:3px 8px;border-radius:4px;color:#fbbf24;">${rec.token}</code></div>
              <div><strong>Expira em:</strong> ${expBr}</div>
            </div>
            <p style="font-size:12px;color:#94a3b8;">Ao abrir a URL, informe exatamente o e-mail e o token acima.</p>
          </div>
        `;

        const sendRes = await sendGovernanceEmail({
          method: method || 'ses',
          toEmail: rec.email_usuario,
          subject,
          htmlBody,
          textBody,
          smtpConfig: smtpConfig || {}
        });

        return sendJSON(res, 200, { success: true, ...sendRes });
      }

      if (pathname === '/api/governance/check-ses' && req.method === 'GET') {
        const sesStatus = await checkSesIdentities();
        return sendJSON(res, 200, { success: true, ...sesStatus });
      }

      // Users Management (Interno / Externo + Encrypted Password)
      if (pathname === '/api/governance/users/create' && req.method === 'POST') {
        const body = await parseBody(req);
        const email = String(body.email_usuario || '').trim().toLowerCase();
        if (!email) return sendJSON(res, 400, { success: false, error: 'Informe o e-mail do usuário.' });
        const tipo = String(body.tipo_usuario || 'EXTERNO').toUpperCase() === 'INTERNO' ? 'INTERNO' : 'EXTERNO';
        const senha = String(body.senha || '').trim();
        const store = loadGovernanceStore();
        const exists = (store.users || []).some(u => String(u.email_usuario || '').toLowerCase() === email);
        if (tipo === 'INTERNO' && !exists && !senha) {
          return sendJSON(res, 400, { success: false, error: 'Para usuário INTERNO novo, defina uma senha inicial de acesso ao Portal.' });
        }

        const usr = upsertGovernanceUser(store, {
          email_usuario: email,
          nome: body.nome || '',
          tipo_usuario: tipo,
          grupo: body.grupo || '',
          senha
        });
        saveGovernanceStore(store);
        const htmlBucket = ENV.AWS_HTML_BUCKET || Object.values(store.dashboards || {})[0]?.bucket || '';
        const portalSync = await syncPortalToS3(htmlBucket, store);

        return sendJSON(res, 200, {
          success: true,
          user: { ...usr, senha_hash: undefined, hasPassword: !!usr.senha_hash },
          portalSynced: !!portalSync.synced
        });
      }

      if (pathname === '/api/governance/users/reset-password' && req.method === 'POST') {
        const body = await parseBody(req);
        const email = String(body.email_usuario || '').trim().toLowerCase();
        if (!email) return sendJSON(res, 400, { success: false, error: 'Informe o e-mail do usuário.' });
        const store = loadGovernanceStore();
        const idx = (store.users || []).findIndex(u => String(u.email_usuario || '').toLowerCase() === email);
        if (idx === -1) return sendJSON(res, 404, { success: false, error: 'Usuário não encontrado.' });

        const tempPass = String(body.nova_senha || '').trim() || ('Dv#' + crypto.randomBytes(4).toString('hex'));
        store.users[idx].senha_hash = hashPasswordIterated(tempPass);
        store.users[idx].tipo_usuario = 'INTERNO';
        store.users[idx].updatedAt = new Date().toISOString();
        saveGovernanceStore(store);

        const htmlBucket = ENV.AWS_HTML_BUCKET || Object.values(store.dashboards || {})[0]?.bucket || '';
        const portalSync = await syncPortalToS3(htmlBucket, store);

        let emailSent = false;
        let emailError = '';
        if (body.sendEmail) {
          try {
            const portalUrl = htmlBucket ? `https://${htmlBucket}.s3.amazonaws.com/portal/index.html` : 'http://localhost:3050/portal.html';
            await sendGovernanceEmail({
              method: 'ses',
              toEmail: email,
              subject: 'Credenciais do Portal Workspace — DV Dash',
              textBody: `Olá ${store.users[idx].nome || email}!\n\nSua senha do Portal Workspace foi definida/resetada.\n\nPortal: ${portalUrl}\nE-mail: ${email}\nNova Senha: ${tempPass}\n`,
              htmlBody: `<div style="font-family:Inter,Arial,sans-serif;max-width:540px;margin:0 auto;padding:24px;background:#0f172a;color:#f8fafc;border-radius:12px;"><h2 style="color:#60a5fa;margin-top:0;">🔑 Nova Senha do Portal Workspace</h2><p>Olá <strong>${store.users[idx].nome || email}</strong>,</p><p>Sua senha de acesso como usuário <strong>INTERNO</strong> foi atualizada:</p><div style="background:#1e293b;padding:16px;border-radius:8px;margin:14px 0;"><div><strong>Portal:</strong> <a href="${portalUrl}" style="color:#6ee7b7;">${portalUrl}</a></div><div style="margin-top:6px;"><strong>Login:</strong> ${email}</div><div style="margin-top:6px;"><strong>Senha:</strong> <code style="background:#020617;padding:3px 8px;border-radius:4px;color:#fbbf24;">${tempPass}</code></div></div></div>`
            });
            emailSent = true;
          } catch (e) {
            emailError = e.message;
          }
        }

        return sendJSON(res, 200, {
          success: true,
          email_usuario: email,
          temporaryPassword: tempPass,
          portalSynced: !!portalSync.synced,
          emailSent,
          emailError
        });
      }

      if (pathname === '/api/governance/users/update' && req.method === 'POST') {
        const body = await parseBody(req);
        const email = String(body.email_usuario || '').trim().toLowerCase();
        const action = String(body.action || '').trim();
        const store = loadGovernanceStore();
        const idx = (store.users || []).findIndex(u => String(u.email_usuario || '').toLowerCase() === email);
        if (idx === -1) return sendJSON(res, 404, { success: false, error: 'Usuário não encontrado.' });

        const usr = store.users[idx];
        const impactedFolders = new Set();

        if (action === 'delete') {
          store.users.splice(idx, 1);
          (store.accesses || []).forEach(a => {
            if (String(a.email_usuario || '').toLowerCase() === email) {
              impactedFolders.add(`${a.bucket}|||${a.pasta}`);
            }
          });
          store.accesses = (store.accesses || []).filter(a => String(a.email_usuario || '').toLowerCase() !== email);
        } else if (action === 'toggle_type') {
          usr.tipo_usuario = usr.tipo_usuario === 'INTERNO' ? 'EXTERNO' : 'INTERNO';
          usr.updatedAt = new Date().toISOString();
        } else if (action === 'toggle_status') {
          usr.status = usr.status === 'BLOQUEADO' ? 'ATIVO' : 'BLOQUEADO';
          usr.updatedAt = new Date().toISOString();
        } else if (action === 'set_group') {
          const gName = String(body.grupo || '').trim();
          const grpObj = gName ? (store.groups || []).find(g => String(g.nome || '').toLowerCase() === gName.toLowerCase()) : null;
          usr.grupo = grpObj ? grpObj.nome : gName;
          usr.rls_regra = grpObj?.rlsRegra || '';
          usr.updatedAt = new Date().toISOString();
        }

        saveGovernanceStore(store);
        for (const pair of impactedFolders) {
          const [b, p] = pair.split('|||');
          await syncAccessJsonToS3(b, p, store);
        }
        const htmlBucket = ENV.AWS_HTML_BUCKET || Object.values(store.dashboards || {})[0]?.bucket || '';
        syncPortalToS3(htmlBucket, store).catch(() => {});

        return sendJSON(res, 200, { success: true });
      }

      // Bulk Access Grant: single user, entire group, or ALL registered users
      if (pathname === '/api/governance/access/grant-bulk' && req.method === 'POST') {
        const body = await parseBody(req);
        const bucket = String(body.bucket || ENV.AWS_HTML_BUCKET || '').trim();
        const pasta = String(body.pasta || '').trim();
        const mode = String(body.mode || 'user').trim(); // 'user' | 'group' | 'all'
        const targetGrupo = String(body.grupo || '').trim();
        const store = loadGovernanceStore();
        const dashMeta = store.dashboards[`${bucket}/${pasta}`];
        if (!dashMeta) return sendJSON(res, 404, { success: false, error: `Dashboard ${bucket}/${pasta} não encontrado.` });

        let expDate;
        if (body.customExpiration) {
          expDate = new Date(body.customExpiration);
        } else {
          const hours = Number(body.expiresInHours ?? 168);
          expDate = new Date(Date.now() + hours * 3600 * 1000);
        }

        let targetEmails = [];
        if (mode === 'all') {
          targetEmails = (store.users || []).filter(u => u.status !== 'BLOQUEADO').map(u => u.email_usuario);
        } else if (mode === 'group') {
          if (!targetGrupo) return sendJSON(res, 400, { success: false, error: 'Selecione o grupo para concessão em lote.' });
          const fromUsers = (store.users || []).filter(u => u.status !== 'BLOQUEADO' && String(u.grupo || '').toLowerCase() === targetGrupo.toLowerCase()).map(u => u.email_usuario);
          const fromAccesses = (store.accesses || []).filter(a => String(a.grupo || '').toLowerCase() === targetGrupo.toLowerCase()).map(a => a.email_usuario);
          targetEmails = Array.from(new Set([...fromUsers, ...fromAccesses]));
        } else {
          const em = String(body.email_usuario || '').trim().toLowerCase();
          if (!em) return sendJSON(res, 400, { success: false, error: 'Selecione ou informe o e-mail do usuário.' });
          targetEmails = [em];
        }

        if (!targetEmails.length) {
          return sendJSON(res, 400, { success: false, error: 'Nenhum usuário ativo encontrado para este critério.' });
        }

        const usersMap = new Map((store.users || []).map(u => [String(u.email_usuario || '').toLowerCase(), u]));
        const groupsMap = new Map((store.groups || []).map(g => [String(g.nome || '').toLowerCase(), g]));
        const createdRecords = [];

        for (const em of targetEmails) {
          const normEm = String(em || '').trim().toLowerCase();
          const uObj = usersMap.get(normEm);
          const chosenGrpName = targetGrupo || uObj?.grupo || '';
          const grpObj = chosenGrpName ? groupsMap.get(chosenGrpName.toLowerCase()) : null;
          const finalGrp = grpObj ? grpObj.nome : chosenGrpName;
          const finalRls = grpObj?.rlsRegra || uObj?.rls_regra || '';

          const isInterno = uObj?.tipo_usuario === 'INTERNO';
          upsertGovernanceUser(store, { email_usuario: normEm, grupo: finalGrp || undefined });

          const record = {
            id: `acc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            bucket,
            pasta,
            dash: dashMeta.dash || pasta,
            url: dashMeta.url,
            email_usuario: normEm,
            acesso_interno: isInterno,
            grupo: finalGrp,
            rls_regra: finalRls,
            rls_fonte: grpObj?.fonte || '',
            rls_campo: grpObj?.campo || '',
            rls_operador: grpObj?.operador || '=',
            rls_valor: grpObj?.regra ?? '',
            token: (isInterno ? 'dv_int_' : 'dv_tok_') + crypto.randomBytes(12).toString('hex'),
            expiracao_token: isInterno ? '' : expDate.toISOString(),
            token_status: 'ATIVO',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          store.accesses = (store.accesses || []).filter(a => !(a.bucket === bucket && a.pasta === pasta && a.email_usuario === normEm));
          store.accesses.push(record);
          createdRecords.push(record);
        }

        saveGovernanceStore(store);
        const syncRes = await syncAccessJsonToS3(bucket, pasta, store);
        syncPortalToS3(bucket, store).catch(() => {});

        return sendJSON(res, 200, {
          success: true,
          count: createdRecords.length,
          records: createdRecords,
          s3Synced: !!syncRes.synced
        });
      }

      // Access Audit Log (records every successful dashboard view into dv_dash_governanca / DynamoDB)
      if (pathname === '/api/governance/audit-log' && req.method === 'POST') {
        const body = await parseBody(req);
        const email = String(body.email_usuario || '').trim().toLowerCase();
        const pasta = String(body.pasta || '').trim();
        if (!email || !pasta) return sendJSON(res, 400, { success: false, error: 'Dados incompletos de auditoria.' });

        const store = loadGovernanceStore();
        const usr = (store.users || []).find(u => String(u.email_usuario || '').toLowerCase() === email);
        const logEntry = {
          id: `LOG#${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          email_usuario: email,
          tipo_usuario: usr?.tipo_usuario || 'EXTERNO',
          bucket: String(body.bucket || ENV.AWS_HTML_BUCKET || ''),
          pasta,
          dash: String(body.dash || pasta),
          grupo: String(body.grupo || usr?.grupo || ''),
          rls_regra: String(body.rls_regra || usr?.rls_regra || ''),
          metodo_acesso: String(body.metodo_acesso || 'TOKEN_GATE'),
          viewed_at: new Date().toISOString()
        };
        store.auditLogs = [logEntry, ...(store.auditLogs || [])].slice(0, 300);
        saveGovernanceStore(store);

        return sendJSON(res, 200, { success: true, log: logEntry });
      }

      // Workspace Portal Login (for INTERNO users)
      if (pathname === '/api/portal/login' && req.method === 'POST') {
        const body = await parseBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const store = loadGovernanceStore();
        const usr = (store.users || []).find(u => String(u.email_usuario || '').toLowerCase() === email);
        if (!usr) return sendJSON(res, 401, { success: false, error: 'Usuário não cadastrado.' });
        if (usr.tipo_usuario !== 'INTERNO') {
          return sendJSON(res, 403, { success: false, error: 'Acesso ao Portal exclusivo para usuários INTERNOS. Usuários externos devem usar o link com Token.' });
        }
        if (usr.status === 'BLOQUEADO') return sendJSON(res, 403, { success: false, error: 'Usuário bloqueado pelo administrador.' });
        if (!usr.senha_hash || !verifyPasswordIterated(password, usr.senha_hash)) {
          return sendJSON(res, 401, { success: false, error: 'E-mail ou senha inválidos.' });
        }

        const dashboards = (store.accesses || [])
          .filter(a => String(a.email_usuario || '').toLowerCase() === email && computeTokenStatus(a) === 'ATIVO')
          .map(a => ({
            bucket: a.bucket,
            pasta: a.pasta,
            dash: a.dash,
            url: a.url,
            token: a.token,
            grupo: a.grupo || usr.grupo || '',
            rls_regra: a.rls_regra || usr.rls_regra || '',
            expiracao_token: a.expiracao_token
          }));

        return sendJSON(res, 200, {
          success: true,
          session: {
            email,
            nome: usr.nome,
            tipo_usuario: 'INTERNO',
            grupo: usr.grupo || '',
            dashboards
          }
        });
      }

      if (pathname === '/api/portal/sync' && req.method === 'POST') {
        const store = loadGovernanceStore();
        const htmlBucket = ENV.AWS_HTML_BUCKET || Object.values(store.dashboards || {})[0]?.bucket || '';
        const resSync = await syncPortalToS3(htmlBucket, store);
        return sendJSON(res, 200, { success: !!resSync.synced, ...resSync });
      }

      if (pathname === '/api/governance/preview' && req.method === 'GET') {
        const pasta = String(parsedUrl.searchParams.get('pasta') || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
        const isThumb = parsedUrl.searchParams.get('thumb') === '1';
        const store = loadGovernanceStore();
        const dashMeta = Object.values(store.dashboards || {}).find(d => d.pasta === pasta);

        const candidates = [
          dashMeta?.previewFile ? path.join(GENERATED_DIR, path.basename(dashMeta.previewFile)) : '',
          path.join(GENERATED_DIR, `_preview_${pasta}.html`),
          path.join(GENERATED_DIR, `${pasta}.html`)
        ].filter(Boolean);

        // Fallback match by title inside generated/ (e.g., Bebidas ai_dash_*.html)
        let targetFile = candidates.find(p => fs.existsSync(p));
        if (!targetFile && dashMeta?.dash) {
          const allGen = fs.readdirSync(GENERATED_DIR).filter(f => f.endsWith('.html')).sort().reverse();
          for (const f of allGen) {
            const p = path.join(GENERATED_DIR, f);
            try {
              const snippet = fs.readFileSync(p, 'utf8').slice(0, 6000);
              if (snippet.includes(dashMeta.dash) || (pasta.includes('categoria_b') && snippet.includes('Beverage'))) {
                targetFile = p;
                break;
              }
            } catch {}
          }
        }

        if (targetFile && fs.existsSync(targetFile)) {
          let htmlOut = fs.readFileSync(targetFile, 'utf8');
          if (isThumb) {
            htmlOut = htmlOut.replace('</head>', '<style>html,body{overflow:hidden !important;pointer-events:none !important;}</style></head>');
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(htmlOut);
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!DOCTYPE html><html><body style="margin:0;background:#0f172a;color:#94a3b8;font-family:Inter,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:20px;"><div><div style="font-size:2rem;margin-bottom:8px;">📊</div><strong>${dashMeta?.dash || pasta}</strong><div style="font-size:12px;margin-top:4px;">Prévia local será exibida após a próxima publicação.</div></div></body></html>`);
      }

      // 11. List Generated Dashboards
      if (pathname === '/api/dashboards' && req.method === 'GET') {
        const files = fs.readdirSync(GENERATED_DIR).filter(f => f.endsWith('.html'));
        const dashboards = files.map(file => {
          const stat = fs.statSync(path.join(GENERATED_DIR, file));
          return {
            filename: file,
            url: `/generated/${file}`,
            createdAt: stat.mtime,
            size: (stat.size / 1024).toFixed(1) + ' KB'
          };
        }).sort((a, b) => b.createdAt - a.createdAt);

        return sendJSON(res, 200, { success: true, dashboards });
      }

      return sendJSON(res, 404, { success: false, error: 'Endpoint não encontrado' });
    } catch (err) {
      console.error('[API Error]', err);
      return sendJSON(res, 500, { success: false, error: err.message });
    }
  }

  if (pathname.startsWith('/generated/')) {
    const filename = path.basename(pathname);
    const filePath = path.join(GENERATED_DIR, filename);
    if (fs.existsSync(filePath)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(filePath).pipe(res);
    }
  }

  let safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
  if (safePath === '/' || safePath === '\\' || safePath === '\\dash' || safePath === '/dash' || safePath === '\\dash\\' || safePath === '/dash/') {
    safePath = '/index.html';
  }

  let filePath = path.join(PUBLIC_DIR, safePath);
  if (!fs.existsSync(filePath)) {
    filePath = path.join(ROOT_DIR, safePath);
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found: ' + safePath);
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Access-Control-Allow-Origin': '*'
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

// =========================================================================
// INTERACTIVE FILTER CUBE + STANDALONE & CONVERTED HTML COMPILER
// =========================================================================
async function buildInteractiveDataPayload(tableExpr, availableCols, widgetsData) {
  const filters = Array.isArray(widgetsData.filters) ? widgetsData.filters : [];
  const govGroups = loadGovernanceStore().groups || [];
  const rlsCols = govGroups.map(g => g.campo).filter(c => c && availableCols.includes(c));
  if (filters.length === 0 && rlsCols.length === 0) return null;

  const kpis = Array.isArray(widgetsData.kpis) ? widgetsData.kpis : [];
  const charts = Array.isArray(widgetsData.charts) ? widgetsData.charts : [];
  const table = widgetsData.table || null;

  const colSet = new Set();
  rlsCols.forEach(c => colSet.add(c));
  filters.forEach(f => f?.field && availableCols.includes(f.field) && colSet.add(f.field));
  kpis.forEach(k => {
    if (k?.field && availableCols.includes(k.field)) colSet.add(k.field);
    if (k?.alertCol && availableCols.includes(k.alertCol)) colSet.add(k.alertCol);
  });
  charts.forEach(c => {
    if (c?.xDim && availableCols.includes(c.xDim)) colSet.add(c.xDim);
    if (c?.yMetric && availableCols.includes(c.yMetric)) colSet.add(c.yMetric);
    if (c?.yMetric2 && availableCols.includes(c.yMetric2)) colSet.add(c.yMetric2);
  });
  if (table && Array.isArray(table.columns)) {
    table.columns.forEach(col => availableCols.includes(col) && colSet.add(col));
    if (table.ruptureCol && availableCols.includes(table.ruptureCol)) colSet.add(table.ruptureCol);
  }

  const neededCols = Array.from(colSet).slice(0, 14);
  if (neededCols.length === 0) return null;

  const filterOptions = {};
  for (const f of filters) {
    if (!availableCols.includes(f.field)) continue;
    try {
      const fCol = sanitizeCol(f.field);
      const opts = await runDuckDB(`SELECT DISTINCT CAST("${fCol}" AS VARCHAR) AS val FROM ${tableExpr} WHERE "${fCol}" IS NOT NULL AND CAST("${fCol}" AS VARCHAR) != '' ORDER BY val ASC LIMIT 120;`);
      filterOptions[f.field] = (Array.isArray(opts) ? opts : []).map(r => r.val);
    } catch {
      filterOptions[f.field] = [];
    }
  }

  let rows = [];
  try {
    const sel = neededCols.map(c => `"${sanitizeCol(c)}"`).join(', ');
    const resRows = await runDuckDB(`SELECT ${sel} FROM ${tableExpr} LIMIT 2500;`);
    rows = Array.isArray(resRows) ? resRows : [];
  } catch {
    rows = [];
  }

  return { filterOptions, rows };
}

function getStandaloneInteractiveScript({ kpis, charts, table, filters, interactiveCube, isLight, textMuted }) {
  const safeGridColor = isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
  const palette = JSON.stringify(CHART_PALETTE);
  return `
  <script>
    const DV_FILTERS = ${JSON.stringify(filters || [])};
    const DV_KPIS = ${JSON.stringify(kpis || [])};
    const DV_CHARTS = ${JSON.stringify(charts.map((c, idx) => ({
      id: 'dv_chart_' + idx,
      altId: 'chart_' + idx,
      title: c.title || ('Gráfico ' + (idx + 1)),
      type: c.type || 'bar',
      xDim: c.xDim,
      yMetric: c.yMetric,
      yMetric2: c.yMetric2 || null,
      agg: (c.agg || 'SUM').toUpperCase(),
      limit: parseInt(c.limit) || 10,
      isDate: !!c.isDate,
      chartData: c.chartData || null
    })))};
    const DV_TABLE = ${JSON.stringify(table || null)};
    const DV_CUBE = ${JSON.stringify(interactiveCube || null)};
    const DV_PALETTE = ${palette};
    const DV_ACTIVE_FILTERS = {};
    const DV_INSTANCES = {};

    function dvFormatMetric(val, fmt) {
      const num = Number(val) || 0;
      if (fmt === 'currency') return 'R$ ' + num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      if (fmt === 'percent') return num.toFixed(1) + '%';
      if (Math.abs(num) >= 1000000) return (num / 1000000).toFixed(2) + 'M';
      if (Math.abs(num) >= 1000) return (num / 1000).toFixed(1) + 'k';
      return num.toLocaleString('pt-BR');
    }

    function dvCreateOrUpdateChart(canvasId, type, data) {
      const el = document.getElementById(canvasId);
      if (!el || !data) return;
      if (DV_INSTANCES[canvasId]) {
        DV_INSTANCES[canvasId].destroy();
      }
      const isHorizontal = type === 'horizontal_bar';
      const chartJsType = isHorizontal ? 'bar' : (type === 'area' ? 'line' : type);
      const isRadial = ['doughnut', 'pie', 'radar', 'polarArea'].includes(chartJsType);
      const options = {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: isHorizontal ? 'y' : 'x',
        plugins: { legend: { labels: { color: '${textMuted}' } } }
      };
      if (!isRadial) {
        options.scales = {
          x: { grid: { color: '${safeGridColor}' }, ticks: { color: '${textMuted}' } },
          y: { grid: { color: '${safeGridColor}' }, ticks: { color: '${textMuted}' } }
        };
      }
      DV_INSTANCES[canvasId] = new Chart(el, { type: chartJsType, data, options });
    }

    function dvGetActiveRlsRule() {
      const ctx = window.DV_USER_CONTEXT;
      if (!ctx) return null;
      if (ctx.rls && ctx.rls.campo && String(ctx.rls.valor ?? '') !== '') return ctx.rls;
      const expr = String(ctx.rls_regra || '').trim();
      if (!expr || expr.toUpperCase() === 'ALL') return null;
      const inM = expr.match(/^([a-zA-Z0-9_]+)\s+IN\s*\((.+)\)$/i);
      if (inM) return { campo: inM[1], operador: 'IN', valor: inM[2] };
      const eqM = expr.match(/^([a-zA-Z0-9_]+)\s*(=|!=)\s*['"]?(.+?)['"]?$/);
      if (eqM) return { campo: eqM[1], operador: eqM[2], valor: eqM[3] };
      return null;
    }

    function dvRowMatchesRls(row, rule) {
      if (!rule || !rule.campo) return true;
      if (!(rule.campo in row)) return true;
      const cell = String(row[rule.campo] ?? '').trim();
      const op = String(rule.operador || '=').toUpperCase();
      const target = String(rule.valor ?? '').trim();
      if (op === 'IN') {
        const list = target.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''));
        return list.includes(cell);
      }
      if (op === '!=') return cell !== target;
      return cell === target;
    }

    function dvGetRlsBaseRows() {
      if (!DV_CUBE || !Array.isArray(DV_CUBE.rows)) return null;
      const rule = dvGetActiveRlsRule();
      if (!rule) return DV_CUBE.rows;
      return DV_CUBE.rows.filter(r => dvRowMatchesRls(r, rule));
    }

    function dvGetFilteredRows() {
      const base = dvGetRlsBaseRows();
      if (!base) return null;
      const entries = Object.entries(DV_ACTIVE_FILTERS).filter(([, v]) => v && v !== 'ALL');
      if (entries.length === 0) return base;
      return base.filter(r => entries.every(([col, val]) => String(r[col] ?? '') === String(val)));
    }

    function dvAgg(nums, agg) {
      if (!nums.length) return 0;
      if (agg === 'COUNT') return nums.length;
      if (agg === 'AVG') return nums.reduce((a, b) => a + b, 0) / nums.length;
      if (agg === 'MAX') return Math.max(...nums);
      if (agg === 'MIN') return Math.min(...nums);
      return nums.reduce((a, b) => a + b, 0);
    }

    function dvRecalculateFromFilters() {
      const rows = dvGetFilteredRows();
      const hasFilters = Object.values(DV_ACTIVE_FILTERS).some(v => v && v !== 'ALL');
      const hasRls = !!dvGetActiveRlsRule();

      if (!rows || (!hasFilters && !hasRls)) {
        // Restore server-computed full-dataset values
        DV_KPIS.forEach((k, idx) => {
          const el = document.querySelector('[data-dv-kpi="' + idx + '"]');
          if (el) el.textContent = k.formattedVal || '0';
        });
        DV_CHARTS.forEach(c => {
          const id = document.getElementById(c.id) ? c.id : c.altId;
          dvCreateOrUpdateChart(id, c.type, c.chartData);
        });
        dvRenderTableRows(DV_TABLE ? DV_TABLE.rows : []);
        return;
      }

      // Client-side recomputation on filtered slice
      DV_KPIS.forEach((k, idx) => {
        const el = document.querySelector('[data-dv-kpi="' + idx + '"]');
        if (!el) return;
        if (k.isRupture) {
          const cnt = rows.filter(r => Number(r[k.field] ?? 0) <= 0).length;
          el.textContent = cnt.toLocaleString('pt-BR');
        } else {
          const vals = rows.map(r => Number(r[k.field])).filter(n => !isNaN(n));
          el.textContent = dvFormatMetric(dvAgg(vals, (k.agg || 'SUM').toUpperCase()), k.format);
        }
      });

      DV_CHARTS.forEach(c => {
        const id = document.getElementById(c.id) ? c.id : c.altId;
        const grouped = new Map();
        rows.forEach(r => {
          let key = String(r[c.xDim] ?? '-');
          if (c.isDate && key.length >= 7) key = key.substring(0, 7);
          if (!grouped.has(key)) grouped.set(key, { v1: [], v2: [] });
          const g = grouped.get(key);
          const n1 = Number(r[c.yMetric]); if (!isNaN(n1)) g.v1.push(n1);
          if (c.yMetric2) { const n2 = Number(r[c.yMetric2]); if (!isNaN(n2)) g.v2.push(n2); }
        });
        let entries = Array.from(grouped.entries()).map(([label, g]) => ({
          label: label.length > 22 ? label.substring(0, 22) + '...' : label,
          val1: Number(dvAgg(g.v1, c.agg).toFixed(2)),
          val2: c.yMetric2 ? Number(dvAgg(g.v2, c.agg).toFixed(2)) : 0
        }));
        entries.sort((a, b) => c.isDate ? a.label.localeCompare(b.label) : (b.val1 - a.val1));
        entries = entries.slice(0, c.limit);
        const isRadial = ['doughnut', 'pie', 'radar', 'polarArea'].includes(c.type);
        const isLineOrArea = ['line', 'area'].includes(c.type);
        const datasets = [{
          label: c.yMetric + ' (' + c.agg + ')',
          data: c.type === 'scatter' ? entries.map((e, i) => ({ x: i + 1, y: e.val1 })) : entries.map(e => e.val1),
          backgroundColor: isRadial ? DV_PALETTE : (c.type === 'area' ? 'rgba(59,130,246,0.25)' : '#3b82f6'),
          borderColor: isLineOrArea || c.type === 'scatter' ? '#3b82f6' : 'transparent',
          tension: 0.35,
          fill: c.type === 'area'
        }];
        if (c.yMetric2 && !isRadial) {
          datasets.push({
            label: c.yMetric2 + ' (' + c.agg + ')',
            data: entries.map(e => e.val2),
            backgroundColor: c.type === 'area' ? 'rgba(16,185,129,0.25)' : '#10b981',
            borderColor: isLineOrArea ? '#10b981' : 'transparent',
            tension: 0.35,
            fill: c.type === 'area'
          });
        }
        dvCreateOrUpdateChart(id, c.type, { labels: entries.map(e => e.label), datasets });
      });

      const rupCol = DV_TABLE?.ruptureCol || 'estoque_saldo';
      const sorted = [...rows].map(r => ({
        ...r,
        is_rupture: Number(r[rupCol] ?? 0) <= 0 ? 1 : 0
      })).slice(0, 50);
      dvRenderTableRows(sorted);
    }

    function dvRenderTableRows(rows) {
      const tbody = document.querySelector('[data-dv-table-body="0"]');
      if (!tbody || !DV_TABLE) return;
      const cols = DV_TABLE.columns || [];
      if (!rows || rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="' + (cols.length + 1) + '" style="text-align:center;padding:20px;opacity:0.6;">Nenhum registro para o filtro selecionado.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.slice(0, 50).map(r =>
        '<tr><td>' + (r.is_rupture ? '<span class="tag-rup">🔴 Ruptura</span>' : '<span class="tag-ok">🟢 Normal</span>') + '</td>' +
        cols.map(c => '<td>' + (r[c] ?? '-') + '</td>').join('') + '</tr>'
      ).join('');
    }

    function dvMountFilterBar() {
      const host = document.querySelector('[data-dv-filters]');
      if (!host || !DV_FILTERS.length) return;
      host.innerHTML = '';
      DV_FILTERS.forEach(f => {
        const wrap = document.createElement('div');
        wrap.className = 'dv-filter-item';
        const lbl = document.createElement('label');
        lbl.textContent = '🔍 ' + (f.label || f.field);
        const sel = document.createElement('select');
        sel.className = 'dv-filter-select';
        const optAll = document.createElement('option');
        optAll.value = 'ALL';
        optAll.textContent = 'Todos (' + (f.label || f.field) + ')';
        sel.appendChild(optAll);
        const baseRlsRows = dvGetRlsBaseRows();
        const vals = baseRlsRows
          ? Array.from(new Set(baseRlsRows.map(r => String(r[f.field] ?? '')).filter(Boolean))).sort()
          : ((DV_CUBE && DV_CUBE.filterOptions && DV_CUBE.filterOptions[f.field]) || []);
        vals.forEach(v => {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = v;
          sel.appendChild(o);
        });
        sel.onchange = () => {
          DV_ACTIVE_FILTERS[f.field] = sel.value;
          dvRecalculateFromFilters();
        };
        wrap.appendChild(lbl);
        wrap.appendChild(sel);
        host.appendChild(wrap);
      });
    }

    document.addEventListener('DOMContentLoaded', () => {
      dvMountFilterBar();
      DV_KPIS.forEach((k, idx) => {
        const el = document.querySelector('[data-dv-kpi="' + idx + '"]');
        if (el && k.formattedVal !== undefined) el.textContent = k.formattedVal;
        const tEl = document.querySelector('[data-dv-kpi-title="' + idx + '"]');
        if (tEl && k.title) tEl.textContent = k.title;
      });
      DV_CHARTS.forEach(c => {
        const id = document.getElementById(c.id) ? c.id : c.altId;
        dvCreateOrUpdateChart(id, c.type, c.chartData);
      });
      const tableHost = document.querySelector('[data-dv-table="0"]');
      if (tableHost && DV_TABLE && !document.querySelector('[data-dv-table-body="0"]')) {
        const cols = DV_TABLE.columns || [];
        tableHost.innerHTML = '<div style="overflow-x:auto;max-height:400px;"><table style="width:100%;border-collapse:collapse;font-size:0.85rem;"><thead><tr><th>Status</th>' +
          cols.map(c => '<th>' + c + '</th>').join('') +
          '</tr></thead><tbody data-dv-table-body="0"></tbody></table></div>';
        dvRenderTableRows(DV_TABLE.rows || []);
      }
      if (dvGetActiveRlsRule() && DV_CUBE && Array.isArray(DV_CUBE.rows)) {
        dvRecalculateFromFilters();
      }
    });
  </script>`;
}

function hydrateConvertedHtmlTemplate(htmlTemplate, { officialSource, kpis, charts, table, filters, interactiveCube }) {
  let html = String(htmlTemplate || '').replace(/\{\{OFFICIAL_SOURCE\}\}/g, officialSource);

  const chartJsCdn = '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>';
  if (!html.includes('chart.js')) {
    if (html.includes('</head>')) html = html.replace('</head>', `  ${chartJsCdn}\n</head>`);
    else html = chartJsCdn + '\n' + html;
  }

  const filterCss = `<style>
    [data-dv-filters] { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0; }
    .dv-filter-item { display: flex; flex-direction: column; gap: 4px; font-size: 0.78rem; }
    .dv-filter-select { padding: 7px 12px; border-radius: 8px; border: 1px solid rgba(148,163,184,0.3); background: rgba(15,23,42,0.85); color: #f1f5f9; font-size: 0.82rem; }
    .tag-rup { background: rgba(239,68,68,0.2); color: #ef4444; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 0.75rem; }
    .tag-ok { background: rgba(16,185,129,0.2); color: #10b981; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 0.75rem; }
  </style>`;
  if (html.includes('</head>')) html = html.replace('</head>', `${filterCss}\n</head>`);

  const scriptBlock = getStandaloneInteractiveScript({
    kpis,
    charts,
    table,
    filters,
    interactiveCube,
    isLight: false,
    textMuted: '#94a3b8'
  });

  if (html.includes('</body>')) return html.replace('</body>', `${scriptBlock}\n</body>`);
  return html + '\n' + scriptBlock;
}

function buildCompleteStandaloneHtml({ title, theme, sourcePath, layout, widgetsData }) {
  const isLight = theme === 'clean-light';
  const nowStr = new Date().toLocaleString('pt-BR');

  const bg = isLight ? '#f8fafc' : '#0b0f19';
  const cardBg = isLight ? '#ffffff' : 'rgba(22, 29, 47, 0.9)';
  const cardBorder = isLight ? '#e2e8f0' : 'rgba(255, 255, 255, 0.08)';
  const textMain = isLight ? '#0f172a' : '#f1f5f9';
  const textMuted = isLight ? '#64748b' : '#94a3b8';

  const kpis = widgetsData.kpis || [];
  const charts = Array.isArray(widgetsData.charts) && widgetsData.charts.length > 0
    ? widgetsData.charts
    : [widgetsData.chart1, widgetsData.chart2].filter(Boolean);
  const table = widgetsData.table || null;
  const filters = Array.isArray(widgetsData.filters) ? widgetsData.filters : [];
  const interactiveCube = widgetsData.interactiveCube || null;
  const sectionOrder = Array.isArray(widgetsData.sectionOrder) && widgetsData.sectionOrder.length > 0
    ? widgetsData.sectionOrder
    : ['kpis', 'charts', 'table'];

  const kpisHtml = kpis.length > 0 ? `
  <div class="kpi-row">
    ${kpis.map((k, idx) => `
      <div class="kpi-card">
        <div class="kpi-label">${k.icon || '📊'} <span data-dv-kpi-title="${idx}">${k.title || 'KPI'}</span></div>
        <div class="kpi-value" data-dv-kpi="${idx}" style="color: ${k.color === 'red' ? '#ef4444' : (k.color === 'green' ? '#10b981' : '#3b82f6')}">${k.formattedVal || '0'}</div>
        <div class="kpi-sub">${k.rate ? `Taxa: <strong>${k.rate}</strong>` : (k.subtitle || 'Calculado no Lake')}</div>
      </div>
    `).join('')}
  </div>` : '';

  const chartsHtml = charts.length > 0 ? `
  <div class="charts-row">
    ${charts.map((c, idx) => `
      <div class="chart-box ${c.fullWidth ? 'full-width' : ''}">
        <h3>${c.title || `Gráfico ${idx + 1}`}</h3>
        <div class="canvas-wrap"><canvas id="chart_${idx}"></canvas></div>
      </div>
    `).join('')}
  </div>` : '';

  const tableHtml = (table && table.rows && table.rows.length > 0) ? `
    <div class="table-box">
      <h3>${table.title || 'Detalhamento Analítico'}</h3>
      <div style="overflow-x: auto; max-height: 400px;">
        <table>
          <thead>
            <tr>
              <th>Status</th>
              ${table.columns.map(c => `<th>${c}</th>`).join('')}
            </tr>
          </thead>
          <tbody data-dv-table-body="0">
            ${table.rows.slice(0, 50).map(r => `
              <tr>
                <td>${r.is_rupture ? '<span class="tag-rup">🔴 Ruptura</span>' : '<span class="tag-ok">🟢 Normal</span>'}</td>
                ${table.columns.map(c => `<td>${r[c] ?? '-'}</td>`).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>` : '';

  const sectionsMap = { kpis: kpisHtml, charts: chartsHtml, table: tableHtml };
  const orderedSectionsHtml = sectionOrder.map(sec => sectionsMap[sec] || '').join('\n');

  const interactiveScript = getStandaloneInteractiveScript({
    kpis,
    charts,
    table,
    filters,
    interactiveCube,
    isLight,
    textMuted
  });

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', sans-serif;
      background: ${bg};
      color: ${textMain};
      min-height: 100vh;
      padding: 24px 32px;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
      padding-bottom: 16px;
      border-bottom: 1px solid ${cardBorder};
      flex-wrap: wrap;
      gap: 16px;
    }
    .brand-title h1 { font-size: 1.4rem; font-weight: 800; color: ${textMain}; }
    .brand-title p { font-size: 0.8rem; color: ${textMuted}; margin-top: 4px; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 0.75rem;
      background: rgba(59, 130, 246, 0.15);
      color: #3b82f6;
      font-family: 'JetBrains Mono', monospace;
    }
    [data-dv-filters] {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      margin-bottom: 22px;
      padding: ${filters.length ? '14px 18px' : '0'};
      background: ${filters.length ? cardBg : 'transparent'};
      border: ${filters.length ? `1px solid ${cardBorder}` : 'none'};
      border-radius: 14px;
    }
    .dv-filter-item { display: flex; flex-direction: column; gap: 5px; min-width: 190px; }
    .dv-filter-item label { font-size: 0.74rem; font-weight: 600; color: ${textMuted}; text-transform: uppercase; }
    .dv-filter-select {
      background: ${isLight ? '#f1f5f9' : 'rgba(15, 23, 42, 0.85)'};
      color: ${textMain};
      border: 1px solid ${cardBorder};
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 0.84rem;
      outline: none;
    }
    .kpi-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 20px;
      margin-bottom: 24px;
    }
    .kpi-card {
      background: ${cardBg};
      border: 1px solid ${cardBorder};
      border-radius: 16px;
      padding: 22px;
      box-shadow: 0 4px 20px rgba(0,0,0,0.15);
      position: relative;
    }
    .kpi-label { font-size: 0.8rem; font-weight: 600; text-transform: uppercase; color: ${textMuted}; }
    .kpi-value { font-size: 2rem; font-weight: 800; margin: 10px 0 4px 0; }
    .kpi-sub { font-size: 0.75rem; color: ${textMuted}; }
    .charts-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(460px, 1fr));
      gap: 20px;
      margin-bottom: 24px;
    }
    .chart-box {
      background: ${cardBg};
      border: 1px solid ${cardBorder};
      border-radius: 16px;
      padding: 22px;
      height: 340px;
      display: flex;
      flex-direction: column;
    }
    .chart-box.full-width {
      grid-column: 1 / -1;
      height: 420px;
    }
    .chart-box h3 { font-size: 1rem; font-weight: 700; margin-bottom: 12px; }
    .canvas-wrap { flex: 1; position: relative; height: 260px; }
    .table-box {
      background: ${cardBg};
      border: 1px solid ${cardBorder};
      border-radius: 16px;
      padding: 22px;
      margin-bottom: 24px;
    }
    .table-box h3 { font-size: 1rem; font-weight: 700; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
    th { text-align: left; padding: 10px 14px; background: rgba(0,0,0,0.2); border-bottom: 1px solid ${cardBorder}; color: ${textMuted}; }
    td { padding: 10px 14px; border-bottom: 1px solid ${cardBorder}; }
    .tag-rup { background: rgba(239, 68, 68, 0.2); color: #ef4444; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 0.75rem; }
    .tag-ok { background: rgba(16, 185, 129, 0.2); color: #10b981; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 0.75rem; }
    .btn { padding: 8px 16px; border-radius: 8px; font-size: 0.85rem; font-weight: 600; cursor: pointer; border: 1px solid ${cardBorder}; background: ${cardBg}; color: ${textMain}; }
  </style>
</head>
<body>
  <header>
    <div class="brand-title">
      <h1>${title}</h1>
      <p>Fonte Oficial: <span class="badge">${sourcePath}</span> • Gerado em: ${nowStr}</p>
    </div>
    <div>
      <button class="btn" onclick="window.print()">🖨️ Imprimir / PDF</button>
    </div>
  </header>

  ${filters.length > 0 ? '<div data-dv-filters="true"></div>' : ''}

  ${orderedSectionsHtml}

  ${interactiveScript}
</body>
</html>`;
}

server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`🚀 DV DASH STUDIO VISUAL & LAKEHOUSE COPILOT ATIVO`);
  console.log(`👉 Acesse no navegador: http://localhost:${PORT}`);
  console.log(`☁️  AWS Lakehouse Bucket: ${ENV.AWS_S3_BUCKET || 'Não configurado'}`);
  console.log(`🦆 DuckDB Engine: ${DUCKDB_BIN}`);
  console.log(`=======================================================`);
});
