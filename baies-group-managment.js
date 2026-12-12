const makeWASocket = require("baileys").default;
const fs = require("fs");
const {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} = require("baileys");

const AUTH_DIR = "./auth/auth";

const qrcode = require("qrcode-terminal");
const QRCode = require("qrcode");

const express = require("express");

const app = express();

app.use(express.json());

const PORT = process.env.PORT || 3000;

let sock = null;


app.post("/create-job-group", async (req, res) => {

    try {

        if (!sock) {
            return res.status(503).json({
                error: "WhatsApp is not connected"
            });
        }


        const {
            name,
            participants
        } = req.body;


        if (!name) {
            return res.status(400).json({
                error: "Missing group name"
            });
        }


        if (!Array.isArray(participants)) {
            return res.status(400).json({
                error: "participants must be an array"
            });
        }


        const jids = participants.map(
            number => `${number}@s.whatsapp.net`
        );


        // Create the group
        const group = await sock.groupCreate(
            name,
            jids
        );


        console.log("Group created:", group.id);


        // Promote participants to admins
        if (jids.length > 0) {

            await sock.groupParticipantsUpdate(
                group.id,
                [jids[0]],
                "promote"
            );

        }


        console.log("Participants promoted.");


        // Get the group invite link
        let inviteLink = null;

        try {

            const inviteCode = await sock.groupInviteCode(group.id);

            inviteLink = `https://chat.whatsapp.com/${inviteCode}`;

            console.log("Invite link:", inviteLink);

        } catch (inviteError) {

            // The group already exists at this point, so don't fail the whole request
            console.error("Failed to get invite link:", inviteError);

        }


        res.json({
            success: true,
            groupId: group.id,
            inviteLink: inviteLink,
            name: name,
            participants: jids
        });

    } catch (error) {

        console.error("Failed to create group:", error);

        res.status(500).json({
            success: false,
            error: error.message
        });

    }

});

let currentQr = null;
let connectionState = "starting";
let lastError = null;

app.get("/qr", async (req, res) => {
    if (!currentQr) {
        return res.status(404).send(`
            <html>
            <head><meta http-equiv="refresh" content="5"></head>
            <body>
                <h1>QR code not available</h1>
                <p>Connection state: <b>${connectionState}</b></p>
                <p>Last error: ${lastError || "none"}</p>
                <p>This page refreshes every 5 seconds.</p>
            </body>
            </html>
        `);
    }

    try {
        const qrImage = await QRCode.toDataURL(currentQr);

        res.send(`
            <!DOCTYPE html>
            <html>
            <head>
                <title>WhatsApp Login</title>
                <meta http-equiv="refresh" content="20">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <style>
                    body {
                        font-family: Arial, sans-serif;
                        text-align: center;
                        margin-top: 50px;
                    }

                    img {
                        width: 400px;
                        max-width: 90vw;
                    }
                </style>
            </head>

            <body>
                <h1>Scan WhatsApp QR Code</h1>
                <img src="${qrImage}" />
                <p>Open WhatsApp → Linked Devices → Link a Device</p>
            </body>
            </html>
        `);
    } catch (error) {
        console.error("Failed to generate QR image:", error);

        res.status(500).send("Failed to generate QR code");
    }
});

async function startWhatsApp() {
    console.log("CWD:", process.cwd());
    console.log("Auth exists:", fs.existsSync("./auth"));

    if (fs.existsSync("./auth")) {
        console.log("Auth files:", fs.readdirSync("./auth"));
    }

    const {
        state,
        saveCreds
    } = await useMultiFileAuthState(AUTH_DIR);

    console.log("Registered:", state.creds.registered);
    console.log("Account:", state.creds.me?.id || null);

    const { version } = await fetchLatestBaileysVersion();
    console.log("Using WA version:", version.join("."));

    connectionState = "connecting";

    sock = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false
    });


    sock.ev.on("creds.update", saveCreds);


    sock.ev.on("connection.update", async (update) => {

        const {
            connection,
            lastDisconnect,
            qr
        } = update;


        if (qr) {

            console.log("Scan this QR code:");
            // console.log(qr);
            // qrcode.generate(qr, {
            //     small: true
            // });
            currentQr = qr;
            connectionState = "waiting for QR scan";
            // const qrImage = await QRCode.toDataURL(qr);
            // console.log(qrImage);

        }


    // if (connection === "open") {

    //     console.log("WhatsApp connected!");
    //     console.log("Logged in as:", sock.user.id);

    //     const participants = [
    //         "972507312654@s.whatsapp.net",
    //         "972525786960@s.whatsapp.net"
    //     ];

    //     try {

    //         const group = await sock.groupCreate(
    //             "My Test Group",
    //             participants
    //         );

    //         console.log("Group created!");
    //         console.log("Group ID:", group.id);

    //         await sock.groupParticipantsUpdate(
    //             group.id,
    //             participants[0],
    //             "promote"
    //         );

    //         console.log("Participants promoted to admins.");

    //     } catch (error) {

    //         console.error("Failed:", error);

    //     }
    // }


        if (connection === "open") {
            currentQr = null;
            connectionState = "connected";
            lastError = null;
            console.log("WhatsApp connected as:", sock.user?.id);
        }


        if (connection === "close") {

            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const message = lastDisconnect?.error?.message;

            currentQr = null;
            connectionState = "disconnected";
            lastError = `${statusCode} ${message || ""}`;

            console.log("WhatsApp disconnected. Status:", statusCode, "Message:", message);


            if (statusCode === DisconnectReason.loggedOut) {

                // Session is dead: wipe saved creds so a fresh QR is generated
                console.log("Logged out. Clearing auth and restarting for a new QR...");
                fs.rmSync(AUTH_DIR, { recursive: true, force: true });

            }

            console.log("Reconnecting in 3 seconds...");
            setTimeout(startWhatsApp, 3000);

        }

    });


    // Listen for messages
    // sock.ev.on("messages.upsert", (event) => {

    //     for (const message of event.messages) {

    //         if (message.key.fromMe) {
    //             continue;
    //         }


    //         const sender =
    //             message.key.remoteJid;


    //         const text =
    //             message.message?.conversation ||
    //             message.message?.extendedTextMessage?.text;


    //         console.log("");
    //         console.log("==============================");
    //         console.log("New message");
    //         console.log("From:", sender);
    //         console.log("Message:", text);
    //         console.log("==============================");

    //     }

    // });

}


// ==============================
// START SERVER
// ==============================
// const PORT = process.env.PORT || 3000;

// app.listen(PORT, "0.0.0.0", () => {
//     console.log(`Server running on port ${PORT}`);
//     startWhatsApp();
// });
app.listen(PORT, () => {

    console.log(`Server listening on port ${PORT}`);

    startWhatsApp();

});