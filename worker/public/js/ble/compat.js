// Web Bluetooth 兼容性提示（W3-6）：iOS Safari 不支持 Web Bluetooth，需要 Bluefy；桌面用 Chrome / Edge。

                                   
                     
                  
 

export function describeBluetoothSupport(userAgent        , hasBluetooth         )                   {
  if (hasBluetooth) {
    return { supported: true, message: '当前浏览器支持 Web Bluetooth，可直接连接附近的屏幕。' };
  }

  const ua = userAgent || '';
  const ios = /iP(hone|ad|od)/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua));
  const safari = /Safari/i.test(ua) && !/Chrome|CriOS|Chromium|Edg|EdgiOS|FxiOS|Firefox/i.test(ua);
  const firefox = /Firefox|FxiOS/i.test(ua);

  if (ios) {
    return {
      supported: false,
      message: 'iOS / iPadOS 上的 Safari 不支持 Web Bluetooth，请使用 Bluefy 浏览器打开本页；或在电脑上用 Chrome / Edge。',
    };
  }
  if (safari) {
    return {
      supported: false,
      message: 'Safari 不支持 Web Bluetooth，请改用 Chrome / Edge（桌面）或 Bluefy（iOS）。',
    };
  }
  if (firefox) {
    return {
      supported: false,
      message: 'Firefox 默认不支持 Web Bluetooth，请改用 Chrome / Edge（桌面）或 Bluefy（iOS）。',
    };
  }
  return {
    supported: false,
    message: '当前浏览器不支持 Web Bluetooth，请使用 Chrome / Edge（桌面 / Android）或 Bluefy（iOS）。',
  };
}
