# Evo AI · demo de WhatsApp para pymes

Demo para venderle automatización por WhatsApp a negocios de Honduras. El asistente:

- responde preguntas frecuentes, horario y ubicación;
- toma pedidos (comedor) o agenda citas (barbería) con el catálogo del negocio;
- pasa el chat a una persona cuando el cliente lo pide, se queja o el bot no entiende dos veces.

Incluye un **simulador web** para hacer la demo sin número real, un **panel del negocio** con
pedidos, citas y derivaciones, y una **página de oferta** corta en `/oferta` (precios en TODO).

No usa dependencias para correr: solo Node.js 22.13 o más reciente. Todo vive en memoria y se borra al
reiniciar el servidor.

Este repo viene de `apps/whatsapp-demo` en
[luiscf1226/evo-ai-mvp](https://github.com/luiscf1226/evo-ai-mvp), de donde se separó
conservando el historial.

## Correr la demo

```bash
npm start
```

Abre <http://localhost:3100>. Elige el negocio arriba, toca las frases de prueba en orden y mira
cómo el pedido o la cita aparecen en el panel. Con “Quiero hablar con una persona” el chat pasa al
panel: ahí respondes como el negocio y luego lo devuelves al bot.

| Ruta       | Qué es                                       |
| ---------- | -------------------------------------------- |
| `/`        | Simulador de chat y panel del negocio        |
| `/oferta`  | Página corta para explicar la oferta a pymes |
| `/webhook` | Webhook de WhatsApp Cloud API (GET y POST)   |
| `/health`  | Estado y modo de envío (`dry-run` o real)    |

## Configurar un negocio

Cada archivo en `businesses/` es un negocio. Copia `comedor.json` (pedidos) o `barberia.json`
(citas) y cambia:

| Campo             | Para qué sirve                                                            |
| ----------------- | ------------------------------------------------------------------------- |
| `id`, `name`      | Identificador (minúsculas y guiones) y nombre visible                     |
| `flow`            | `orders` para pedidos o `appointments` para citas                         |
| `hours`           | Un rango `"HH:MM-HH:MM"` por día, o `null` si cierra                      |
| `catalog`         | Productos o servicios con `price` y `aliases` (cómo los escribe la gente) |
| `faqs`            | Palabras clave y la respuesta                                             |
| `handoffKeywords` | Palabras que pasan el chat a una persona                                  |
| `staffName`       | Quién atiende cuando el bot deriva                                        |
| `delivery`        | Solo pedidos: costo, tiempo y zona de entrega                             |
| `appointments`    | Solo citas: duración de cada cita y cuántos días mostrar                  |

Si un archivo tiene un error, el servidor no arranca y dice en español qué campo corregir.

## Conectar WhatsApp Cloud API

Sin variables de entorno el webhook corre en modo prueba: procesa mensajes pero no manda nada.
Para conectarlo a un número de prueba de Meta:

1. En <https://developers.facebook.com/apps> crea una app de tipo **Business** y agrega el producto
   **WhatsApp**. Meta crea un número de prueba y te deja agregar hasta 5 números destinatarios.
2. En **WhatsApp > Configuración de la API** copia el **Phone number ID** y genera un token. El
   token temporal dura 24 horas; para algo estable crea un **usuario del sistema** en el Business
   Manager con permiso `whatsapp_business_messaging` y genera un token permanente.
3. En **Configuración de la app > Básica** copia la **clave secreta de la app**.
4. Inventa un verify token (cualquier texto largo).
5. Guarda los cuatro valores como secretos, nunca en el repositorio ni en un chat. Agrega también
   `PANEL_TOKEN`, la contraseña del panel:

   ```bash
   cp .env.example .env   # .env está en .gitignore
   # llena WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET,
   # WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID y PANEL_TOKEN
   node --env-file=.env src/server.mjs
   ```

6. Expón el servidor con una URL HTTPS pública (por ejemplo un túnel) y en **WhatsApp >
   Configuración > Webhook** pon `https://TU-URL/webhook` y el mismo verify token. Suscríbete al
   campo **messages**.
7. Escribe al número de prueba desde un número agregado como destinatario.

En cuanto hay verify token o token de acceso, el servidor no arranca sin `WHATSAPP_APP_SECRET` ni
`PANEL_TOKEN`. Rechaza webhooks sin firma válida (`X-Hub-Signature-256`) y pide la contraseña del
panel en todo menos `/webhook` y `/health`, así el túnel público no expone los chats.

## Pruebas

```bash
npm test
```

El CI (`.github/workflows/ci.yml`) corre `npm test` con Node 22.13 en cada PR y en cada push a
`main`.

Cubren un pedido completo, un pedido para recoger, cancelación, derivación a persona (pedida y
automática), una cita con horario ocupado, la validación de configuración y el webhook con el
payload de ejemplo de `test/fixtures/` (verificación, firma, reintentos, avisos de entrega,
mensajes que no son texto y la respuesta de una persona saliendo por WhatsApp).

## Capturas

`npm install` y luego `npm run capturas` abre el simulador en Chromium con Playwright (única
dependencia de desarrollo), completa un pedido, una derivación y una cita, y guarda las imágenes en `docs/capturas/`. Si
Playwright no encuentra su navegador, apunta `CHROME_PATH` a un Chrome o Chromium local.

## Límites conocidos

- Entiende mensajes por palabras clave, no con un modelo de lenguaje. Es predecible para una demo;
  un siguiente paso es usar un LLM para entender frases libres.
- Guarda todo en memoria. Para clientes reales hace falta una base de datos.
- Solo manda mensajes de texto dentro de la ventana de 24 horas que abre el cliente. Avisar al
  dueño fuera de esa ventana necesitaría plantillas aprobadas por Meta.
