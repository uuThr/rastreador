/* Transporte Bluetooth (Nordic UART) com o Stick. Só Web Bluetooth — no iPhone, pelo Bluefy. */
const BLE = (() => {
  const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const TX  = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';  // Stick → site (notify)
  const RX  = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';  // site → Stick (write)
  const enc = new TextEncoder();
  let dev = null, rxCh = null, handlers = null;

  function onDisc() { rxCh = null; if (handlers) handlers.onDisconnect(); }
  function onValue(ev) { if (handlers) handlers.onPacket(ev.target.value); }

  async function connect(h) {
    if (!navigator.bluetooth) throw new Error('Sem Bluetooth aqui. No iPhone, abra pelo Bluefy.');
    handlers = h;
    // lista todos os aparelhos (não filtra pelo nome: o Stick pode estar com outro nome)
    dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [NUS] });
    dev.removeEventListener('gattserverdisconnected', onDisc);
    dev.addEventListener('gattserverdisconnected', onDisc);
    const srv = await dev.gatt.connect();
    let svc;
    try { svc = await srv.getPrimaryService(NUS); }
    catch (e) { try { dev.gatt.disconnect(); } catch (_) {} throw new Error('esse aparelho não é o Stick do rastreador — escolha outro na lista.'); }
    const tx = await svc.getCharacteristic(TX);
    const rx = await svc.getCharacteristic(RX);
    tx.removeEventListener('characteristicvaluechanged', onValue);
    tx.addEventListener('characteristicvaluechanged', onValue);
    await tx.startNotifications();
    rxCh = rx;
  }
  async function send(s) {
    if (!rxCh) return;
    const b = enc.encode(s);
    try { rxCh.writeValueWithoutResponse ? await rxCh.writeValueWithoutResponse(b) : await rxCh.writeValue(b); }
    catch (e) { try { await rxCh.writeValue(b); } catch (_) {} }
  }
  return { connect, send, get connected() { return !!rxCh; } };
})();
