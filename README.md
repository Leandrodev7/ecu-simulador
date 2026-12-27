# ECU Simulator

Simulador interativo de motor e ECU para navegador, sem instalação, sem servidor
e sem dependências externas. A lógica de controle é executada por um binário
WebAssembly (C11), não por valores fixos ou animações.

> **DADOS SIMULADOS / FLAGS LÓGICAS.** Não há placa, pino de MCU, sensor real,
> bobina ou injetor. A geometria CMP é sintética de bancada (1 pulso/360°,
> dentes 20..40) e o PMS C1 = 0° é premissa de bancada. **Não instalar em veículo.**

## Como executar

1. Extraia o ZIP em uma pasta qualquer.
2. Dê **duplo clique em `index.html`**.

O binário WebAssembly está embutido em base64 em `wasm/ecu_wasm_data.js` e é
instanciado diretamente via `WebAssembly.instantiate`, funcionando em `file://`
sem `fetch`, sem CORS e sem permissões especiais. O arquivo `wasm/ecu_sim.wasm`
também está disponível como artefato separado.

## Funcionalidades

- **RPM** calculado pelo decoder 60-2 e alvo ajustável (200..8000 RPM).
- **Onda CKP 60-2 e CMP** desenhada a partir das amostras geradas pelo binário.
- **Estado de sincronismo**: CKP, CMP, `SYNC_OK`/`NO_SYNC` e falha ativa.
- **Ângulo do virabrequim (0..720°)**, **avanço de ignição**, **dwell**,
  disparos/perdidos e cálculo de combustível.
- **Permissões lógicas** de combustível, ignição e sequencial.
- **Injeção de falhas**: perda de sinal CKP, pulsos espúrios, perda de pulso
  CMP, pulso extra e fase fora da janela, com timeout e recuperação.
- **Controles**: partir, pausar/retomar, parar, reiniciar, RPM, MAP, IAT e
  limpar falhas.
- **8 cenários reproduzíveis**, executados em instância isolada do motor com
  critérios e valores observados exibidos na tela.
- Layout responsivo para desktop e celular.

## Limitações

- Todos os dados são **simulados**; não representa um veículo ou ECU física.
- A lógica de controle é distribuída somente em forma compilada (WebAssembly):
  o código-fonte C original não faz parte deste pacote público. Como qualquer
  binário entregue ao navegador, não é possível impedir engenharia reversa do
  módulo compilado.
- Validado em Google Chrome (Windows) em `file://`; não testado em Safari,
  Firefox ou dispositivos móveis físicos.
- Sem telemetria, sem rede e sem integração com hardware.

## Arquivos deste pacote

| Caminho | Função |
|---|---|
| `index.html` | Página principal |
| `css/style.css` | Estilos e layout responsivo |
| `js/app.js` | Interface, canvas e ponte de comandos/estado |
| `wasm/ecu_sim.wasm` | Módulo WebAssembly compilado |
| `wasm/ecu_wasm_data.js` | Base64 do módulo para uso em `file://` |
| `README.md` | Este documento |
| `MANIFEST_SHA256.txt` | SHA-256 dos arquivos publicados |
