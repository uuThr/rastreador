# Firmware do Stick

`rastreador.py` roda no **M5Stack StickS3** (ESP32-S3, IMU BMI270) preso no tornozelo, com MicroPython do **UIFlow 2.0**.

## Como mandar pro Stick

### Jeito mais fácil: Custom Edit (Python)

1. No UIFlow 2.0, abra a aba **Python** e ligue **Custom Edit**.
2. Apague **tudo** que estiver no editor e cole o arquivo inteiro `main.py` (já tem os imports, o `setup()` e o tratamento de erro).
3. Toque em **Run** primeiro; se a tela acender, grave com **Run Always** (download).

Se der erro, o `print_error_msg` do UIFlow mostra a mensagem na tela do Stick e no console.

### Pelo bloco "Execute mpy code"

1. Abra o UIFlow 2.0 (web IDE), entre na sua conta e conecte o StickS3.
2. No bloco de **imports**, deixe `import time` e `import os`.
3. No **Setup**, depois de `M5.begin()`, ponha um bloco **Execute mpy code** e cole o conteúdo inteiro de `rastreador.py`.
   - O UIFlow coloca esse código dentro de `def setup():`, por isso o estado "global" é guardado em listas/dicionários (`st`, `scr`, `rs`, `chg_t`).
   - `M5`, `Imu`, `Power`, `BtnA` e `Widgets` são fornecidos pelo próprio UIFlow.
4. Grave com **Run Always** (e não *Run Once*): com *Run Once* o programa some quando o Stick reinicia.

## Uso

- Clique: começa a gravar · segure 3 s: para.
- Segure 1 s (parado): troca o modo (futebol ↔ corrida). O modo fica salvo em `/flash/rmode.txt`.
- A tela apaga sozinha depois de 30 s; um clique acende.

## Protocolo e formato

Os detalhes do Bluetooth (Nordic UART, nome `rastreador`) e do arquivo bruto `.r4` estão no README da raiz.
Arquivos ficam em `/flash/runNNN.r4` e só são apagados quando o site pede (`D<nome>`), depois de salvos no celular.
