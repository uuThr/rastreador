# Rastreador - main.py completo para o UIFlow 2.0 em modo "Custom Edit" (Python).
# Apague TUDO que estiver no editor e cole este arquivo inteiro.
# Gerado a partir de firmware/rastreador.py (mesmo codigo, dentro de setup()).
import os, sys, io
import M5
from M5 import *
import time


def setup():
  M5.begin()
  import struct, math, bluetooth
  try:
    import network
  except Exception:
    network = None
  PERIOD = 22
  BLK = 45
  BLK_BYTES = 4 + BLK * 9
  HOLD_STOP = 3000
  HOLD_MODE = 1000
  STEP_TH = 1.6
  STEP_REF = 250
  SPRINT_TH = 1.0
  MODES = ['FUTEBOL', 'CORRIDA']
  UART_UUID = bluetooth.UUID('6E400001-B5A3-F393-E0A9-E50E24DCCA9E')
  TX_UUID = bluetooth.UUID('6E400003-B5A3-F393-E0A9-E50E24DCCA9E')
  RX_UUID = bluetooth.UUID('6E400002-B5A3-F393-E0A9-E50E24DCCA9E')
  st = {'mode': 0, 'epoch': 0, 'epoch_at': 0, 'go': False, 'stop': False}
  scr = [True, time.ticks_ms()]
  SCR_OFF = 30000
  try:
    with open('/flash/rmode.txt') as mf:
      st['mode'] = int(mf.read()) % 2
  except Exception:
    pass

  def save_mode():
    try:
      with open('/flash/rmode.txt', 'w') as mf:
        mf.write(str(st['mode']))
    except Exception:
      pass

  class BLEUart:
    def __init__(self, name):
      self.ble = bluetooth.BLE()
      self.name = name
      self.cmds = []
      self.setup()
    def setup(self):
      self.ble.active(True)
      try:
        self.ble.config(mtu=247)
      except Exception:
        pass
      self.ble.irq(self.irq)
      ((self.tx, self.rx),) = self.ble.gatts_register_services(((UART_UUID, ((TX_UUID, 0x0012), (RX_UUID, 0x000C))),))
      self.ble.gatts_set_buffer(self.rx, 100, True)
      self.conns = set()
      self.mtu = 23
      self.adv_t = time.ticks_ms()
      self.adv_fail = 0
      self.adv()
    def reset(self):
      # pilha do Bluetooth travada: desliga, liga e registra o servico de novo
      try:
        self.ble.active(False)
        time.sleep_ms(200)
        self.setup()
      except Exception as e:
        print('BLE reset erro', e)
    def keep_adv(self):
      # desconectado: volta a anunciar a cada 5 s (o anuncio dentro do irq as vezes falha e o Stick some da lista)
      if self.conns or time.ticks_diff(time.ticks_ms(), self.adv_t) < 5000:
        return
      self.adv_t = time.ticks_ms()
      self.adv()
      if self.adv_fail >= 3:
        self.reset()
    def irq(self, event, data):
      if event == 1:
        self.conns.add(data[0])
      elif event == 2:
        self.conns.discard(data[0])
        self.mtu = 23
        self.adv()
      elif event == 3:
        if data[1] == self.rx:
          self.cmds.append(bytes(self.ble.gatts_read(self.rx)))
      elif event == 21:
        self.mtu = data[1]
    def adv(self):
      try:
        n = self.name.encode()
        self.ble.gap_advertise(200000, adv_data=bytes([2, 1, 6, len(n) + 1, 9]) + n)
        self.adv_fail = 0
      except Exception:
        self.adv_fail += 1
    def on(self):
      return len(self.conns) > 0
    def payload(self):
      return max(15, min(self.mtu - 3, 244) - 5)
    def send(self, b, tries=1):
      ok = False
      for c in list(self.conns):
        for i in range(tries):
          try:
            self.ble.gatts_notify(c, self.tx, b)
            ok = True
            break
          except Exception:
            time.sleep_ms(6)
      return ok

  try:
    bt = BLEUart('rastreador')
  except Exception as e:
    print('BLE erro', e)
    bt = None

  def wifi(on):
    if network is None:
      return
    try:
      network.WLAN(network.STA_IF).active(on)
    except Exception:
      pass

  def batt():
    try:
      return int(Power.getBatteryLevel())
    except Exception:
      return 255

  chg_t = [None]

  def chg_raw():
    for fn in ('isCharging', 'getChargingStatus'):
      try:
        return bool(getattr(Power, fn)())
      except Exception:
        pass
    try:
      return Power.getVBUSVoltage() > 4000
    except Exception:
      return None

  def charging():
    r = chg_raw()
    now = time.ticks_ms()
    if r:
      chg_t[0] = now
    return chg_t[0] is not None and time.ticks_diff(now, chg_t[0]) < 30000

  def u16(v):
    v = int(v)
    return 0 if v < 0 else (65535 if v > 65535 else v)

  def s12(v):
    v = int(v)
    if v > 2047:
      v = 2047
    elif v < -2047:
      v = -2047
    return v & 0xFFF

  def now_unix():
    if st['epoch'] == 0:
      return 0
    return st['epoch'] + time.ticks_diff(time.ticks_ms(), st['epoch_at']) // 1000

  def status(state, el=0, steps=0, cad=0, inten=0.0, maxa=0.0, spr=0, flags=0):
    if bt and bt.on():
      bt.send(b'S' + struct.pack('<BBHHHHHHBB', state, st['mode'], u16(el), u16(steps), u16(cad), u16(inten * 1000), u16(maxa * 100), u16(spr), max(0, min(255, batt())), flags))

  def set_bri(v):
    try:
      Widgets.setBrightness(v)
    except Exception:
      try:
        M5.Lcd.setBrightness(v)
      except Exception:
        pass

  def show(lines, color=0xFFFFFF):
    M5.Lcd.fillScreen(0x000000)
    try:
      M5.Lcd.setFont(M5.Lcd.FONTS.DejaVu12)
      M5.Lcd.setTextSize(1)
    except Exception:
      pass
    M5.Lcd.setTextColor(color, 0x000000)
    M5.Lcd.setCursor(0, 0)
    for s in lines:
      M5.Lcd.print(s + '\n')

  def free_kb():
    s = os.statvfs('/flash')
    return s[0] * s[3] // 1024

  def mins_left():
    return max(0, free_kb() - 24) * 1024 // (BLK_BYTES * 1000 // (PERIOD * BLK)) // 60

  def list_files():
    return sorted([f for f in os.listdir('/flash') if f.startswith('run') and (f.endswith('.r4') or f.endswith('.r3') or f.endswith('.bin'))])

  def next_name():
    fs = os.listdir('/flash')
    n = 1
    while ('run%03d.r4' % n) in fs or ('run%03d.r3' % n) in fs or ('run%03d.bin' % n) in fs:
      n += 1
    return 'run%03d.r4' % n

  BG = 0x111214
  CARD = 0x24272d
  MUTED = 0x8a8f98
  WHITE = 0xf2f2f2
  RED = 0xff4d4d
  GREEN = 0x50e07a
  YEL = 0xffd23f
  ACC = [0xb8f23a, 0x39d0ff]
  MODE_TXT = ['futebol', 'corrida']
  try:
    W = M5.Lcd.width()
    H = M5.Lcd.height()
  except Exception:
    W = 135
    H = 240
  SZ = {'DejaVu9': 1, 'DejaVu12': 1, 'DejaVu18': 2, 'DejaVu24': 2, 'DejaVu40': 3, 'DejaVu56': 4}

  def font(n):
    try:
      M5.Lcd.setFont(getattr(M5.Lcd.FONTS, n))
      M5.Lcd.setTextSize(1)
    except Exception:
      try:
        M5.Lcd.setTextSize(SZ.get(n, 2))
      except Exception:
        pass

  def tw(s):
    try:
      return M5.Lcd.textWidth(s)
    except Exception:
      return len(s) * 6 * 2

  def txt(s, y, f='DejaVu18', c=WHITE, x=None, bg=BG):
    font(f)
    M5.Lcd.setTextColor(c, bg)
    w = tw(s)
    if x is None:
      x = (W - w) // 2
    elif x < 0:
      x = W + x - w
    M5.Lcd.drawString(s, x, y)
    return w

  def txtfit(s, y, fonts, c=WHITE, bg=BG):
    for f in fonts:
      font(f)
      if tw(s) <= W - 6:
        return txt(s, y, f, c, None, bg)
    return txt(s, y, fonts[-1], c, None, bg)

  def header():
    M5.Lcd.fillScreen(BG)
    on = bt is not None and bt.on()
    M5.Lcd.fillCircle(10, 11, 4, ACC[st['mode']] if on else 0x3a3d44)
    txt('BT', 5, 'DejaVu12', WHITE if on else MUTED, 18)
    b = batt()
    bx = W - 28
    M5.Lcd.drawRect(bx, 5, 22, 12, MUTED)
    M5.Lcd.fillRect(bx + 22, 8, 3, 6, MUTED)
    if b != 255:
      col = GREEN if b > 50 else (YEL if b > 20 else RED)
      M5.Lcd.fillRect(bx + 2, 7, max(1, 18 * min(b, 100) // 100), 8, col)
      txt('%d%%' % b, 5, 'DejaVu12', WHITE, bx - 4 - tw('%d%%' % b))
    if charging():
      M5.Lcd.fillTriangle(bx + 12, 4, bx + 6, 12, bx + 11, 12, YEL)
      M5.Lcd.fillTriangle(bx + 10, 18, bx + 16, 10, bx + 11, 10, YEL)

  def footer(lines, y0):
    M5.Lcd.fillRoundRect(6, y0, W - 12, H - y0 - 6, 10, CARD)
    y = y0 + 8
    for dot, a, b in lines:
      M5.Lcd.fillCircle(18, y + 7, 5, dot)
      txt(a, y, 'DejaVu12', WHITE, 30, CARD)
      txt(b, y, 'DejaVu12', MUTED, -14, CARD)
      y += 22

  def ready_screen():
    set_bri(100 if scr[0] else 0)
    try:
      acc = ACC[st['mode']]
      header()
      M5.Lcd.fillRoundRect(8, 28, W - 16, 30, 15, acc)
      txt(MODE_TXT[st['mode']].upper(), 34, 'DejaVu18', BG, None, acc)
      txtfit(str(mins_left()), 72, ['DejaVu56', 'DejaVu40', 'DejaVu24'])
      txt('min livres', 134, 'DejaVu12', MUTED)
      b = batt()
      if b != 255 and b < 50:
        txt('carregue antes', 152, 'DejaVu12', YEL)
      elif st['mode'] == 1:
        txt('use com o celular', 152, 'DejaVu12', MUTED)
      footer([(RED, 'gravar', 'clique'), (acc, 'trocar modo', '1s')], H - 58)
    except Exception as e:
      print('ui', e)
      show([MODES[st['mode']], '%d min' % mins_left(), 'clique: gravar'], 0x50C8FF)

  def peek(name, sec, steps, sprints, full):
    set_bri(60)
    try:
      acc = ACC[st['mode']]
      header()
      M5.Lcd.fillCircle(14, 36, 6, RED)
      txt('REC', 29, 'DejaVu18', RED, 26)
      txt(MODE_TXT[st['mode']], 31, 'DejaVu12', acc, -8)
      txtfit('%d:%02d' % (sec // 60, sec % 60), 58, ['DejaVu40', 'DejaVu24'])
      cw = (W - 18) // 2
      for i, (v, l) in enumerate(((steps, 'passadas'), (sprints, 'piques'))):
        x = 6 + i * (cw + 6)
        M5.Lcd.fillRoundRect(x, 108, cw, 52, 8, CARD)
        s = str(v)
        fn = 'DejaVu24'
        font(fn)
        if tw(s) > cw - 6:
          fn = 'DejaVu18'
          font(fn)
        txt(s, 116 if fn == 'DejaVu24' else 119, fn, WHITE, x + (cw - tw(s)) // 2, CARD)
        font('DejaVu9')
        txt(l, 144, 'DejaVu9', MUTED, x + (cw - tw(l)) // 2, CARD)
      if full:
        txt('memoria cheia', 170, 'DejaVu12', YEL)
      elif st['mode'] == 1:
        on = bt is not None and bt.on()
        txt('ao vivo no cel' if on else 'cel desconectado', 170, 'DejaVu12', acc if on else MUTED)
      txt('segure 3s', H - 44, 'DejaVu12', MUTED)
      txt('para parar', H - 26, 'DejaVu12', MUTED)
    except Exception as e:
      print('ui', e)
      show(['GRAVANDO', '%dm%02ds' % (sec // 60, sec % 60)], 0xFF5050)

  def stopping(held):
    set_bri(100)
    try:
      M5.Lcd.fillRect(0, H - 52, W, 52, BG)
      txt('parando %.1fs' % ((HOLD_STOP - held) / 1000), H - 48, 'DejaVu12', YEL)
      M5.Lcd.fillRoundRect(10, H - 26, W - 20, 12, 6, CARD)
      M5.Lcd.fillRoundRect(10, H - 26, max(12, (W - 20) * min(held, HOLD_STOP) // HOLD_STOP), 12, 6, YEL)
    except Exception as e:
      print('ui', e)
      show(['PARANDO', 'em %.1fs' % ((HOLD_STOP - held) / 1000)], 0xFFFF00)

  def saved_screen(name, sec, steps, sprints, ended_low):
    set_bri(100)
    try:
      header()
      cx = W // 2
      M5.Lcd.fillCircle(cx, 62, 26, GREEN)
      for d in range(-2, 3):
        M5.Lcd.drawLine(cx - 13, 62 + d, cx - 4, 71 + d, BG)
        M5.Lcd.drawLine(cx - 4, 71 + d, cx + 13, 52 + d, BG)
      txt('salvo', 96, 'DejaVu18', GREEN)
      txtfit('%d:%02d' % (sec // 60, sec % 60), 122, ['DejaVu40', 'DejaVu24'])
      txt('%d passadas' % steps, 172, 'DejaVu12', WHITE)
      txt('%d piques' % sprints, 192, 'DejaVu12', WHITE)
      txt(('memoria cheia - ' if ended_low else '') + name[0:6], H - 22, 'DejaVu9', YEL if ended_low else MUTED)
    except Exception as e:
      print('ui', e)
      show(['SALVO', name[0:6], '%dm%02ds' % (sec // 60, sec % 60)], 0x50FF50)

  def busy_screen(t, sub):
    set_bri(100)
    try:
      header()
      txt(t, 90, 'DejaVu18', ACC[st['mode']])
      txt(sub, 120, 'DejaVu12', MUTED)
    except Exception:
      show([t, sub], 0xFFFF00)

  def send_file(name, offset):
    path = '/flash/' + name
    try:
      size = os.stat(path)[6]
    except Exception:
      bt.send(b'N' + name.encode(), 20)
      return
    f = open(path, 'rb')
    f.seek(offset)
    pos = offset
    while pos < size:
      if not bt.on():
        break
      if any(c[:1] == b'X' for c in bt.cmds):
        bt.cmds = []
        break
      chunk = f.read(bt.payload())
      if not chunk:
        break
      if not bt.send(b'B' + struct.pack('<I', pos) + chunk, 80):
        break
      pos += len(chunk)
    f.close()
    bt.send(b'Z' + struct.pack('<I', pos) + name.encode(), 30)

  def handle_cmds(busy):
    if not bt:
      return
    while bt.cmds:
      c = bt.cmds.pop(0)
      k = c[:1]
      try:
        a = c[1:].decode().strip()
      except Exception:
        a = ''
      if k == b'T':
        try:
          st['epoch'] = int(a)
          st['epoch_at'] = time.ticks_ms()
        except Exception:
          pass
      elif k == b'P':
        st['stop'] = True
      elif busy:
        continue
      elif k == b'R':
        st['go'] = True
      elif k == b'M':
        st['mode'] = int(a) % 2
        save_mode()
        ready_screen()
      elif k == b'L':
        for fn in list_files():
          try:
            sz = os.stat('/flash/' + fn)[6]
          except Exception:
            sz = 0
          bt.send(b'F' + struct.pack('<I', sz) + fn.encode(), 30)
        bt.send(b'E' + struct.pack('<I', free_kb()), 30)
      elif k == b'G':
        p = a.split(',')
        busy_screen('enviando', p[0])
        send_file(p[0], int(p[1]) if len(p) > 1 else 0)
        ready_screen()
      elif k == b'D':
        if '/' not in a and a.startswith('run'):
          try:
            os.remove('/flash/' + a)
            bt.send(b'K' + a.encode(), 30)
          except Exception:
            bt.send(b'N' + a.encode(), 30)
        ready_screen()

  def stream_block(idx, blk):
    if not (bt and bt.on()):
      return
    n = bt.payload() - 2
    part = 0
    for o in range(0, len(blk), n):
      bt.send(b'R' + struct.pack('<HBB', idx & 0xFFFF, part, 1 if o + n >= len(blk) else 0) + blk[o:o + n], 3)
      part += 1

  def record():
    name = next_name()
    mode = st['mode']
    f = open('/flash/' + name, 'wb')
    f.write(b'RUN4' + struct.pack('<BBBBI', 4, mode, 1000 // PERIOD, 12, now_unix()))
    f.flush()
    wifi(False)
    peek(name, 0, 0, 0, False)
    time.sleep_ms(1500)
    set_bri(0)
    t0 = time.ticks_ms()
    next_t = t0
    press_start = None
    last_ui = t0
    peek_until = 0
    st['stop'] = False
    st['go'] = False
    full = False
    ended_low = False
    blk = bytearray()
    bidx = 0
    k = 0
    last_step = t0
    steps = 0
    step_times = []
    sprints = 0
    hi = 0
    s_int = 0.0
    s_max = 0.0
    s_n = 0
    sec = 0
    last_tx = t0
    while True:
      now = time.ticks_ms()
      if time.ticks_diff(now, next_t) >= 0:
        next_t = time.ticks_add(next_t, PERIOD)
        if time.ticks_diff(now, next_t) > 200:
          next_t = now
        ax, ay, az = Imu.getAccel()
        gx, gy, gz = Imu.getGyro()
        if k == 0:
          blk = bytearray(struct.pack('<I', time.ticks_diff(now, t0)))
        a0 = s12(ax * 128)
        a1 = s12(ay * 128)
        a2 = s12(az * 128)
        g0 = s12(gx)
        g1 = s12(gy)
        g2 = s12(gz)
        blk += bytes((a0 & 0xFF, (a0 >> 8) | ((a1 & 0xF) << 4), a1 >> 4, a2 & 0xFF, (a2 >> 8) | ((g0 & 0xF) << 4), g0 >> 4, g1 & 0xFF, (g1 >> 8) | ((g2 & 0xF) << 4), g2 >> 4))
        k += 1
        mag = math.sqrt(ax * ax + ay * ay + az * az)
        s_int += abs(mag - 1.0)
        s_n += 1
        if mag > s_max:
          s_max = mag
        if mag > STEP_TH and time.ticks_diff(now, last_step) > STEP_REF:
          steps += 1
          last_step = now
          step_times.append(now)
        if k == BLK:
          k = 0
          if not full:
            f.write(blk)
            if bidx % 10 == 9:
              f.flush()
              if free_kb() < 24:
                full = True
                f.close()
                if mode == 0:
                  ended_low = True
                  break
          if mode == 1:
            stream_block(bidx, blk)
          bidx += 1
      if time.ticks_diff(now, last_tx) >= 1000:
        last_tx = now
        sec = time.ticks_diff(now, t0) // 1000
        inten = s_int / s_n if s_n else 0.0
        if inten > SPRINT_TH:
          hi += 1
          if hi == 2:
            sprints += 1
        else:
          hi = 0
        while step_times and time.ticks_diff(now, step_times[0]) > 10000:
          step_times.pop(0)
        status(1, sec, steps, len(step_times) * 12, inten, s_max, sprints, 1 if full else 0)
        s_int = 0.0
        s_max = 0.0
        s_n = 0
        handle_cmds(True)
        if bt:
          bt.keep_adv()
        if peek_until and time.ticks_diff(now, peek_until) >= 0:
          peek_until = 0
          set_bri(0)
      if st['stop']:
        break
      M5.update()
      if BtnA.isPressed():
        if press_start is None:
          press_start = now
          peek(name, sec, steps, sprints, full)
          peek_until = time.ticks_add(now, 3000)
        held = time.ticks_diff(now, press_start)
        if held >= HOLD_STOP:
          break
        if held > 400 and time.ticks_diff(now, last_ui) > 250:
          stopping(held)
          last_ui = now
      elif press_start is not None:
        press_start = None
        if time.ticks_diff(now, last_ui) < 1000:
          peek(name, sec, steps, sprints, full)
    if not full:
      if k:
        f.write(blk)
      f.close()
    wifi(True)
    status(2, sec, steps, 0, 0, 0, sprints, 1 if full else 0)
    saved_screen(name, sec, steps, sprints, ended_low)
    while BtnA.isPressed():
      M5.update()
      time.sleep_ms(20)

  M5.Lcd.setTextSize(1)
  ready_screen()
  last_hb = time.ticks_ms()
  press = None
  toggled = False
  salvo_until = 0
  rs = [0]
  while True:
    M5.update()
    now = time.ticks_ms()
    if not scr[0] and BtnA.isPressed():
      scr[0] = True
      scr[1] = now
      ready_screen()
      while BtnA.isPressed():
        M5.update()
        time.sleep_ms(20)
      continue
    if BtnA.isPressed():
      scr[1] = now
      if press is None:
        press = now
        toggled = False
      elif not toggled and time.ticks_diff(now, press) >= HOLD_MODE:
        st['mode'] = 1 - st['mode']
        save_mode()
        toggled = True
        salvo_until = 0
        ready_screen()
    elif press is not None:
      if not toggled:
        record()
        salvo_until = time.ticks_add(time.ticks_ms(), 6000)
        scr[0] = True
        scr[1] = time.ticks_ms()
      press = None
    handle_cmds(False)
    if st['go']:
      record()
      salvo_until = time.ticks_add(time.ticks_ms(), 6000)
      scr[0] = True
      scr[1] = time.ticks_ms()
    if salvo_until and time.ticks_diff(now, salvo_until) >= 0:
      salvo_until = 0
      ready_screen()
    if time.ticks_diff(now, last_hb) >= 1000:
      last_hb = now
      status(0)
      if bt:
        bt.keep_adv()
      charging()
      if scr[0] and not salvo_until and press is None and time.ticks_diff(now, scr[1]) > SCR_OFF:
        scr[0] = False
        set_bri(0)
      rs_cnt = rs[0] + 1
      rs[0] = rs_cnt
      if rs_cnt >= 10 and not salvo_until and press is None:
        rs[0] = 0
        ready_screen()
    time.sleep_ms(20)


def loop():
  M5.update()


if __name__ == '__main__':
  try:
    setup()
    while True:
      loop()
  except (Exception, KeyboardInterrupt) as e:
    try:
      from utility import print_error_msg
      print_error_msg(e)
    except ImportError:
      print("please update to latest firmware")
