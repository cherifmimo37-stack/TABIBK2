// ============================================================
// TABIBK | Medical Appointment Booking System
// server.js | Stable PostgreSQL Version
// ============================================================

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createVaccinationRouter } = require("./vaccination");

const admin = require("firebase-admin");
// ============================================================
// FIREBASE ADMIN — PUSH NOTIFICATIONS
// ============================================================

let firebaseMessaging = null;

try {
    const projectId =
        process.env.FIREBASE_PROJECT_ID;

    const clientEmail =
        process.env.FIREBASE_CLIENT_EMAIL;

    const privateKey =
        String(
            process.env.FIREBASE_PRIVATE_KEY || ""
        ).replace(/\\n/g, "\n");

    if (
        projectId &&
        clientEmail &&
        privateKey
    ) {
        if (!admin.apps.length) {
            admin.initializeApp({
                credential: admin.credential.cert({
                    projectId,
                    clientEmail,
                    privateKey
                })
            });
        }

        firebaseMessaging =
            admin.messaging();

        console.log(
            "Firebase Admin initialized."
        );
    } else {
        console.warn(
            "Firebase credentials missing; push notifications disabled."
        );
    }
} catch (error) {
    console.error(
        "Firebase Admin initialization failed:",
        error.message
    );

    firebaseMessaging = null;
}

const app = express();

// ============================================================
// TABIBK APK DOWNLOAD
// ============================================================

app.get("/download", (req, res) => {
    res.redirect(
        "https://github.com/cherifmimo37-stack/TABIBK2/releases/latest/download/app-debug.apk"
    );
});

const WILAYAS_FILE = path.join(
    __dirname,
    "wilayas.json"
);

const WILAYAS_DATA = JSON.parse(
    fs.readFileSync(
        WILAYAS_FILE,
        "utf8"
    )
);
// ============================================================
// CONFIGURATION
// ============================================================

const PORT = process.env.PORT || 10000;

const DATABASE_FILE = path.join(
    __dirname,
    "database.json"
);

// Never fall back to a public, hard-coded administrator key.
const ADMIN_KEY =
    typeof process.env.ADMIN_KEY === "string"
        ? process.env.ADMIN_KEY.trim()
        : "";

const DOCTOR_SESSION_DAYS = 7;

app.use(
    express.json({
        limit: "3mb"
    })
);

app.use(
    express.urlencoded({
        extended: true
    })
);

app.use(
    express.static(
        path.join(__dirname, "public")
    )
);

// ============================================================
// POSTGRESQL
// ============================================================

let databaseCache = null;
let databaseReady = false;
let databaseInitPromise = null;

let pgPool = null;

let databaseSaveQueue = Promise.resolve();

if (process.env.DATABASE_URL) {

    const {
        Pool
    } = require("pg");

    pgPool = new Pool({

        connectionString:
            process.env.DATABASE_URL,

        ssl: {
            rejectUnauthorized: false
        },

        max: 5,

        idleTimeoutMillis: 30000,

        connectionTimeoutMillis: 10000
    });

    pgPool.on(
        "error",
        error => {
            console.error(
                "PostgreSQL pool error:",
                error
            );
        }
    );

} else {

    console.error(
        "DATABASE_URL is not configured."
    );
}

const vaccinationRouter = createVaccinationRouter({
    pool: pgPool,
    adminKey: ADMIN_KEY,
    wilayas: WILAYAS_DATA,
    sendPush: async (tokens, notification, data = {}) => {
        if (!firebaseMessaging) {
            throw new Error("Firebase Admin is not initialized; push notification was not sent.");
        }
        if (!Array.isArray(tokens) || !tokens.length) return;
        const uniqueTokens = [...new Set(tokens)].filter(Boolean).slice(0, 500);
        if (!uniqueTokens.length) return;
        const response = await firebaseMessaging.sendEachForMulticast({
            tokens: uniqueTokens,
            notification: {
                title: String(notification.title || "طبيبك"),
                body: String(notification.body || "")
            },
            data: Object.fromEntries(
                Object.entries(data).map(([key, value]) => [key, String(value)])
            ),
            android: {
                priority: "high",
                notification: {
                    channelId: (data.type === "vaccination_reminder_24h" || data.type === "vaccination_reminder_1h") ? "tabibk_patient_reminders_v1" : "tabibk_notifications_v2",
                    sound: "tabibk_notification",
                    visibility: "public"
                }
            }
        });

        if (response.successCount === 0) {
            throw new Error("Firebase could not deliver the notification to any registered device.");
        }

        // Remove expired Firebase registrations so future sends target active devices only.
        const invalidTokens = uniqueTokens.filter((deviceToken, index) => {
            const result = response.responses[index];
            const code = result?.error?.code || "";
            return !result?.success && (
                code === "messaging/registration-token-not-registered" ||
                code === "messaging/invalid-registration-token"
            );
        });
        if (invalidTokens.length) {
            await pgPool.query(
                "DELETE FROM vaccination_device_tokens WHERE token = ANY($1::text[])",
                [invalidTokens]
            );
        }
        return response;
    }
});
app.use("/api/vaccination", vaccinationRouter);

// ============================================================
// EMPTY DATABASE
// ============================================================

function createEmptyDatabase() {

    return {

        wilayas: [

            {
                id: 1,

                name: "ورڨلة",

                municipalities: [

                    "ورڨلة",
                    "الرويسات",
                    "عين البيضاء",
                    "سيدي خويلد",
                    "حاسي بن عبد الله",
                    "حاسي مسعود",
                    "البرمة",
                    "انقوسة",
                    "الحجيرة",
                    "الطيبات",
                    "تقرت"

                ]
            }

        ],

        doctors: [],

        appointments: [],

        notifications: [],

        doctorAds: [],
        adminAds: []
    };
}

// ============================================================
// NORMALIZE DATABASE
// ============================================================

function normalizeDatabase(database) {

    if (
        !database ||
        typeof database !== "object"
    ) {
        database =
            createEmptyDatabase();
    }

    if (
        !Array.isArray(
            database.wilayas
        )
    ) {
        database.wilayas = [];
    }

    if (
        !Array.isArray(
            database.doctors
        )
    ) {
        database.doctors = [];
    }

    if (
        !Array.isArray(
            database.appointments
        )
    ) {
        database.appointments = [];
    }

    if (
        !Array.isArray(
            database.notifications
        )
    ) {
        database.notifications = [];
    }

    if (!Array.isArray(database.doctorAds)) {
        database.doctorAds = [];
    }

    if (!Array.isArray(database.adminAds)) {
        database.adminAds = [];
    }

    database.adminAds = database.adminAds
        .filter(ad => ad && typeof ad === "object")
        .map(ad => ({
            ...ad,
            id: String(ad.id || crypto.randomBytes(12).toString("hex")),
            title: String(ad.title || "").trim().slice(0, 100),
            description: String(ad.description || "").trim().slice(0, 1000),
            imageData: undefined,
            icon: ["📢", "📣", "🩺", "🏥", "📅", "🔔", "⭐", "❤️"].includes(ad.icon) ? ad.icon : "📢",
            theme: ["navy", "teal", "plum", "amber"].includes(ad.theme) ? ad.theme : "navy",
            active: ad.active !== false,
            createdAt: String(ad.createdAt || new Date().toISOString()),
            updatedAt: String(ad.updatedAt || ad.createdAt || new Date().toISOString())
        }));

    database.doctorAds = database.doctorAds
        .filter(ad => ad && typeof ad === "object")
        .map((ad, index) => ({
            ...ad,
            id: String(ad.id || crypto.randomBytes(12).toString("hex")),
            doctorId: Number(ad.doctorId) || 0,
            title: String(ad.title || "").trim().slice(0, 100),
            description: String(ad.description || "").trim().slice(0, 1000),
            emoji: ["🩺", "🏥", "📅", "💊", "❤️", "🧪", "🦷", "👶", "🩻", "🌟", "📢"].includes(ad.emoji) ? ad.emoji : "🩺",
            imageUrl: String(ad.imageUrl || "").trim().slice(0, 550000),
            startDate: String(ad.startDate || ""),
            endDate: String(ad.endDate || ""),
            status: ["pending", "approved", "rejected", "paused"].includes(ad.status)
                ? ad.status
                : "pending",
            createdAt: String(ad.createdAt || new Date().toISOString()),
            updatedAt: String(ad.updatedAt || ad.createdAt || new Date().toISOString())
        }));

    // --------------------------------------------------------
// Admin notifications
// --------------------------------------------------------

if (!Array.isArray(database.adminNotifications)) {
    database.adminNotifications = [];
}

database.adminNotifications =
    database.adminNotifications.map(
        (notification, index) => ({
            ...notification,

            id:
                Number(notification.id) ||
                index + 1,

            doctorId:
                Number(notification.doctorId) || 0,

            title:
                String(notification.title || "إشعار جديد"),

            message:
                String(notification.message || ""),

            type:
                String(notification.type || "general"),

            read:
                notification.read === true,

            createdAt:
                String(
                    notification.createdAt ||
                    new Date().toISOString()
                )
        })
    );
    
    if (
!Array.isArray(
 database.supportMessages
        )
    ) {
        database.supportMessages = [];
    }

    // --------------------------------------------------------
    // Wilayas
    // --------------------------------------------------------

    database.wilayas =
        database.wilayas.map(
            (wilaya, index) => {

                return {

                    id:
                        Number(wilaya.id) ||
                        index + 1,

                    name:
                        String(
                            wilaya.name || ""
                        ),

                    municipalities:
                        Array.isArray(
                            wilaya.municipalities
                        )
                            ? wilaya.municipalities.map(
                                municipality =>
                                    String(
                                        municipality
                                    )
                            )
                            : []

                };

            }
        );

    // --------------------------------------------------------
    // Doctors
    // --------------------------------------------------------

    database.doctors =
        database.doctors.map(
            (doctor, index) => {

                const workingHours =
                    doctor.workingHours &&
                    typeof doctor.workingHours === "object"
                        ? doctor.workingHours
                        : {};

                const vacation =
                    doctor.vacation &&
                    typeof doctor.vacation === "object"
                        ? doctor.vacation
                        : {};

                return {

                    ...doctor,
                    gender:
    String(
        doctor.gender || "male"
    ),

                    id:
                        Number(doctor.id) ||
                        index + 1,

                    name:
                        String(
                            doctor.name || ""
                        ),

                    specialty:
                        String(
                            doctor.specialty || ""
                        ),

                    wilaya:
                        String(
                            doctor.wilaya || ""
                        ),

                    municipality:
                        String(
                            doctor.municipality || ""
                        ),

                    phone:
                        String(
                            doctor.phone || ""
                        ),

                    whatsapp:
                        String(
                            doctor.whatsapp ||
                            doctor.phone ||
                            ""
                        ),

                    duration:
                        Number(
                            doctor.duration
                        ) || 15,

                    active:
                        doctor.status === "pending" ||
                        doctor.status === "rejected" ||
                        doctor.status === "inactive"
                            ? false
                            : doctor.active !== false,

                    status:
                        doctor.status === "pending" ||
                        doctor.status === "rejected" ||
                        doctor.status === "inactive"
                            ? doctor.status
                            : "approved",

online:
    doctor.online === true,

workingHours: {

                        enabled:
                            workingHours.enabled !== false,

                        days:
                            Array.isArray(
                                workingHours.days
                            )
                                ? workingHours.days
                                : [0, 1, 2, 3, 4],

                        open:
                            workingHours.open ||
                            "08:00",

                        close:
                            workingHours.close ||
                            "17:00"

                    },

                    vacation: {

                        enabled:
                            vacation.enabled === true,

                        startDate:
                            vacation.startDate || "",

                        endDate:
                            vacation.endDate || ""

                    }

                };

            }
        );

    // --------------------------------------------------------
    // Appointments
    // --------------------------------------------------------

    database.appointments =
        database.appointments.map(
            (appointment, index) => {

                return {

                    ...appointment,

                    id:
                        Number(
                            appointment.id
                        ) || index + 1,

                    doctorId:
                        Number(
                            appointment.doctorId
                        ) || 0,

                    patientName:
                        String(
                            appointment.patientName || ""
                        ),

                    patientPhone:
                        String(
                            appointment.patientPhone || ""
                        ),

                    patientAge:
                        appointment.patientAge !== undefined
                            ? appointment.patientAge
                            : "",

                    patientGender:
                        appointment.patientGender || "",

                    reason:
                        appointment.reason || "",

                    notes:
                        appointment.notes || "",

                    date:
                        appointment.date || "",

                    time:
                        appointment.time || "",

                    bookingNumber:
                        appointment.bookingNumber || "",

                    queueNumber:
                        Number(
                            appointment.queueNumber
                        ) || 0,

                    status:
                        appointment.status ||
                        "pending"

                };

            }
        );

    // --------------------------------------------------------
    // Notifications
    // --------------------------------------------------------

    database.notifications =
        database.notifications.map(
            (notification, index) => {

                return {

                    ...notification,

                    id:
                        Number(
                            notification.id
                        ) || index + 1,

                    doctorId:
                        notification.doctorId === null ||
                        notification.doctorId === undefined
                            ? null
                            : Number(
                                notification.doctorId
                            ),

                    appointmentId:
                        notification.appointmentId === null ||
                        notification.appointmentId === undefined
                            ? null
                            : Number(
                                notification.appointmentId
                            ),

                    patientPhone:
                        notification.patientPhone ||
                        "",

                    bookingNumber:
                        notification.bookingNumber ||
                        "",

                    title:
                        notification.title ||
                        "إشعار",

                    message:
                        notification.message ||
                        "",

                    type:
                        notification.type ||
                        "general",

                    read:
                        notification.read === true,

                    createdAt:
                        notification.createdAt ||
                        new Date().toISOString()

                };

            }
        );

    return database;
}

// ============================================================
// LEGACY JSON DATABASE
// ============================================================

function readLegacyDatabase() {

    try {

        if (
            !fs.existsSync(
                DATABASE_FILE
            )
        ) {
            return null;
        }

        const raw =
            fs.readFileSync(
                DATABASE_FILE,
                "utf8"
            );

        return normalizeDatabase(
            JSON.parse(raw)
        );

    } catch (error) {

        console.error(
            "Legacy database read error:",
            error
        );

        return null;
    }
}

// ============================================================
// READ DATABASE
// ============================================================

function readDatabase() {

    if (!databaseCache) {

        databaseCache =
            readLegacyDatabase() ||
            createEmptyDatabase();

        databaseCache =
            normalizeDatabase(
                databaseCache
            );
    }

    return databaseCache;
}

// ============================================================
// SAVE DATABASE
// Safe serialized PostgreSQL writes
// ============================================================


function saveDatabase(database) {

    // Preserve the latest saved vacation settings
    // when another request submits an older database snapshot.
    if (
        databaseCache &&
        Array.isArray(databaseCache.doctors) &&
        database &&
        Array.isArray(database.doctors)
    ) {
        const latestVacations = new Map(
            databaseCache.doctors.map(doctor => [
                Number(doctor.id),
                doctor.vacation &&
                typeof doctor.vacation === "object"
                    ? { ...doctor.vacation }
                    : null
            ])
        );

        database.doctors = database.doctors.map(doctor => {
            const latestVacation =
                latestVacations.get(Number(doctor.id));

            return latestVacation
                ? {
                    ...doctor,
                    vacation: { ...latestVacation }
                }
                : doctor;
        });
    }

    databaseCache =
        normalizeDatabase(database);

    if (
        !pgPool ||
        !databaseReady
    ) {
        return databaseSaveQueue;
    }

    const snapshot =
        JSON.parse(
            JSON.stringify(
                databaseCache
            )
        );

    databaseSaveQueue =
        databaseSaveQueue
            .catch(() => {})
            .then(
                () =>
                    pgPool.query(
                        `
                        INSERT INTO tabibk_data
                        (
                            id,
                            data,
                            updated_at
                        )
                        VALUES
                        (
                            1,
                            $1::jsonb,
                            NOW()
                        )
                        ON CONFLICT(id)
                        DO UPDATE SET
                            data = EXCLUDED.data,
                            updated_at = NOW()
                        `,
                        [
                            JSON.stringify(snapshot)
                        ]
                    )
            )
            .catch(error => {
                console.error(
                    "PostgreSQL save error:",
                    error
                );

                return false;
            });

    return databaseSaveQueue;
}
// ============================================================
// INITIALIZE DATABASE
// ============================================================

async function initializeDatabase() {

    if (databaseInitPromise) {
        return databaseInitPromise;
    }

    databaseInitPromise =
        (async () => {

            if (!pgPool) {

                throw new Error(
                    "DATABASE_URL is required."
                );
            }

            await pgPool.query(
                "SELECT 1"
            );

            await vaccinationRouter.initialize();

            await pgPool.query(
                `
                CREATE TABLE IF NOT EXISTS
                tabibk_data
                (
                    id INTEGER PRIMARY KEY,
                    data JSONB NOT NULL,
                    updated_at
                        TIMESTAMPTZ
                        NOT NULL
                        DEFAULT NOW()
                )
                `
            );

            const result =
                await pgPool.query(
                    `
                    SELECT data
                    FROM tabibk_data
                    WHERE id = 1
                    `
                );

            if (
                result.rows.length > 0
            ) {

                databaseCache =
                    normalizeDatabase(
                        result.rows[0].data
                    );

                console.log(
                    "TABIBK database loaded from PostgreSQL."
                );

            } else {

                const legacyDatabase =
                    readLegacyDatabase() ||
                    createEmptyDatabase();

                databaseCache =
                    normalizeDatabase(
                        legacyDatabase
                    );

                await pgPool.query(
                    `
                    INSERT INTO tabibk_data
                    (
                        id,
                        data,
                        updated_at
                    )
                    VALUES
                    (
                        1,
                        $1::jsonb,
                        NOW()
                    )
                    `,
                    [
                        JSON.stringify(
                            databaseCache
                        )
                    ]
                );

                console.log(
                    "TABIBK database initialized in PostgreSQL."
                );
            }

            databaseReady = true;

            return databaseCache;

        })();

    return databaseInitPromise;
}

// ============================================================
// HELPERS
// ============================================================

function generateBookingNumber() {

    const date =
        new Intl.DateTimeFormat(
            "en-CA",
            {
                timeZone:
                    "Africa/Algiers"
            }
        ).format(
            new Date()
        )
        .replace(/-/g, "");

    const random =
        Math.floor(
            100000 +
            Math.random() * 900000
        );

    return `TBK-${date}-${random}`;
}

// ------------------------------------------------------------

function generateId(array) {

    if (
        !Array.isArray(array) ||
        array.length === 0
    ) {
        return 1;
    }

    return (
        Math.max(
            ...array.map(
                item =>
                    Number(item.id) || 0
            )
        ) + 1
    );
}

// ------------------------------------------------------------

function cleanDoctor(doctor) {

    if (!doctor) {
        return null;
    }

    const result =
        JSON.parse(
            JSON.stringify(
                doctor
            )
        );

    delete result.password;
    delete result.loginPassword;

    return result;
}

// ------------------------------------------------------------

function cleanDoctors(doctors) {

    return doctors.map(
        cleanDoctor
    );
}
function cleanPublicDoctor(doctor) {

    const result = cleanDoctor(doctor);

    if (!result) {
        return null;
    }

    delete result.fcmTokens;

    return result;
}
// ------------------------------------------------------------

const PASSWORD_HASH_PREFIX = "scrypt";

function hashDoctorPassword(password) {
    return new Promise((resolve, reject) => {
        const salt = crypto.randomBytes(16).toString("hex");
        crypto.scrypt(String(password), salt, 64, (error, derivedKey) => {
            if (error) return reject(error);
            resolve(
                PASSWORD_HASH_PREFIX + "$" +
                salt + "$" +
                derivedKey.toString("hex")
            );
        });
    });
}

function verifyDoctorPassword(password, storedValue) {
    const stored = String(storedValue || "");

    if (!stored.startsWith(PASSWORD_HASH_PREFIX + "$")) {
        // Backward-compatible verification for existing legacy accounts.
        // The password is upgraded to scrypt after a successful login.
        const providedBuffer = Buffer.from(String(password));
        const storedBuffer = Buffer.from(stored);
        return Promise.resolve(
            storedBuffer.length > 0 &&
            providedBuffer.length === storedBuffer.length &&
            crypto.timingSafeEqual(providedBuffer, storedBuffer)
        );
    }

    const parts = stored.split("$");
    if (parts.length !== 3 || !/^[a-f0-9]{32}$/i.test(parts[1]) ||
        !/^[a-f0-9]{128}$/i.test(parts[2])) {
        return Promise.resolve(false);
    }

    return new Promise((resolve, reject) => {
        crypto.scrypt(String(password), parts[1], 64, (error, derivedKey) => {
            if (error) return reject(error);
            const expected = Buffer.from(parts[2], "hex");
            resolve(
                expected.length === derivedKey.length &&
                crypto.timingSafeEqual(expected, derivedKey)
            );
        });
    });
}

function getDoctorPassword(doctor) {
    return doctor.password || doctor.loginPassword || "";
}

// ------------------------------------------------------------

function normalizePhone(phone) {

    let value =
        String(
            phone || ""
        )
        .trim()
        .replace(
            /[\s\-().]/g,
            ""
        );

    if (
        value.startsWith("00")
    ) {
        value =
            "+" +
            value.slice(2);
    }

    return value;
}

// ------------------------------------------------------------

function createNotification(
    database,
    data
) {

    const notification = {

        id:
            generateId(
                database.notifications
            ),

        doctorId:
            data.doctorId === undefined
                ? null
                : data.doctorId,

        appointmentId:
            data.appointmentId === undefined
                ? null
                : data.appointmentId,

        patientPhone:
            normalizePhone(
                data.patientPhone || ""
            ),

        bookingNumber:
            data.bookingNumber || "",

        type:
            data.type || "general",

        title:
            data.title || "إشعار",

        message:
            data.message || "",

        read: false,

        createdAt:
            new Date().toISOString()

    };

    database.notifications.push(
        notification
    );

    return notification;
}

// ------------------------------------------------------------

/* ============================================================
   SEND PUSH NOTIFICATION TO DOCTOR DEVICES
============================================================ */

async function sendDoctorPushNotification(
    doctor,
    notification
) {
    if (
    !firebaseMessaging ||
    !doctor ||
    !notification ||
    !["new_appointment", "admin", "admin_announcement", "support_message", "doctor_approved"].includes(notification.type)
) {
    return;
}

    const tokens = [
        ...new Set(
            (
                Array.isArray(doctor.fcmTokens)
                    ? doctor.fcmTokens
                    : []
            ).filter(
                token =>
                    typeof token === "string" &&
                    token.trim().length > 0
            )
        )
    ];

    if (tokens.length === 0) {
        return;
    }

    const results =
        await Promise.allSettled(
            tokens.map(token =>
                firebaseMessaging.send({
                    token,

                    notification: {
                        title: notification.title,
                        body: notification.message
                    },

                    data: {
                        type: notification.type,
                        bookingNumber:
                            String(notification.bookingNumber || ""),
                        appointmentId:
                            String(notification.appointmentId || "")
                    },

                    android: {
                        priority: "high",
                        notification: {
                            channelId: "tabibk_notifications_v2",
                            sound: "tabibk_notification"
                        }
                    }
                })
            )
        );

    results.forEach((result, index) => {
        if (result.status === "rejected") {
            console.error(
                "Doctor push notification failed:",
                result.reason?.message || "Unknown error"
            );
        }
    });
}


/* ============================================================
   SEND PUSH NOTIFICATION TO ADMIN DEVICES
============================================================ */

async function sendAdminPushNotification(notification) {
    if (
        !firebaseMessaging ||
        !notification
    ) {
        return;
    }

    const database = readDatabase();

    const tokens = [
        ...new Set(
            (
                Array.isArray(database.adminFcmTokens)
                    ? database.adminFcmTokens
                    : []
            ).filter(
                token =>
                    typeof token === "string" &&
                    token.trim().length > 0
            )
        )
    ];

    if (tokens.length === 0) {
        console.warn(
            "Admin push skipped: no registered admin devices."
        );
        return;
    }

    const results = await Promise.allSettled(
        tokens.map(token =>
            firebaseMessaging.send({
                token,

                notification: {
                    title: notification.title,
                    body: notification.message
                },

                data: {
                    type: String(notification.type || "admin_notification"),
                    doctorId: String(notification.doctorId || "")
                },

                android: {
                    priority: "high",
                    notification: {
                        channelId: "tabibk_notifications_v2",
                        sound: "tabibk_notification"
                    }
                }
            })
        )
    );

    results.forEach(result => {
        if (result.status === "rejected") {
            console.error(
                "Admin push notification failed:",
                result.reason?.message || "Unknown error"
            );
        }
    });
}


/* ============================================================
   PATIENT PUSH NOTIFICATIONS
============================================================ */


async function sendPatientPushNotification(
    appointment,
    notification
) {
    if (
        !firebaseMessaging ||
        !appointment ||
        !notification
    ) {
        return false;
    }

    const tokens = [
        ...new Set(
            (
                Array.isArray(appointment.patientFcmTokens)
                    ? appointment.patientFcmTokens
                    : []
            ).filter(
                token =>
                    typeof token === "string" &&
                    token.trim().length > 0
            )
        )
    ];

    if (tokens.length === 0) {
        console.warn(
            "Patient reminder skipped: no registered FCM token."
        );
        return false;
    }
    
    const isPatientReminder =
        notification.type === "reminder_24h" ||
        notification.type === "reminder_1h";

    const patientChannelId = isPatientReminder
        ? "tabibk_patient_reminders_v1"
        : "tabibk_notifications_v2";


    const results = await Promise.allSettled(
        tokens.map(token =>
            firebaseMessaging.send({
                token,

                notification: {
                    title: String(
                        notification.title || "طبيبك"
                    ),
                    body: String(
                        notification.message || ""
                    )
                },

                                data: {
                    type: String(notification.type || ""),
                    bookingNumber: String(
                        appointment.bookingNumber || ""
                    ),
                    appointmentId: String(
                        appointment.id || ""
                    )
                },

                android: {
                    priority: "high",
                    notification: {
                        channelId: patientChannelId,
                        sound: "tabibk_notification"
                    }
                }
            })
        )
    );

    let sent = false;

    results.forEach(result => {
        if (result.status === "fulfilled") {
            sent = true;
        } else {
            console.error(
                "Patient push notification failed:",
                result.reason?.message || "Unknown error"
            );
        }
    });

    return sent;
}


function createDoctorToken() {

    return crypto
        .randomBytes(48)
        .toString("hex");
}

// ------------------------------------------------------------

function getTokenFromRequest(req) {

    const authorization =
        req.headers.authorization || "";

    if (
        !authorization.startsWith(
            "Bearer "
        )
    ) {
        return null;
    }

    return authorization
        .slice(7)
        .trim();
}

// ============================================================
// DOCTOR SESSIONS
// ============================================================

const doctorSessions =
    new Map();

// ============================================================
// ADMIN AUTH
// ============================================================

function safeStringEqual(left, right) {
    const leftBuffer = Buffer.from(String(left ?? ""));
    const rightBuffer = Buffer.from(String(right ?? ""));
    return (
        leftBuffer.length > 0 &&
        leftBuffer.length === rightBuffer.length &&
        crypto.timingSafeEqual(leftBuffer, rightBuffer)
    );
}

function checkAdminKey(
    req,
    res,
    next
) {

    if (!ADMIN_KEY) {
        return res.status(503).json({
            success: false,
            message: "إعداد مفتاح الإدارة غير مكتمل على الخادم"
        });
    }

    const headerKey =
        req.headers["x-admin-key"];

    const bearerKey =
        getTokenFromRequest(req);

    const providedKey =
        headerKey ||
        bearerKey;

    if (
        !providedKey ||
        !safeStringEqual(providedKey, ADMIN_KEY)
    ) {

        return res
            .status(401)
            .json({
                success: false,
                message:
                    "مفتاح الإدارة غير صحيح"
            });
    }

    next();
}

// ============================================================
// DOCTOR AUTH
// ============================================================

function checkDoctorAuth(
    req,
    res,
    next
) {

    const token =
        getTokenFromRequest(req);

    if (!token) {

        return res
            .status(401)
            .json({
                success: false,
                message:
                    "غير مصرح"
            });
    }

    const session =
        doctorSessions.get(
            token
        );

    if (!session) {

        return res
            .status(401)
            .json({
                success: false,
                message:
                    "انتهت الجلسة"
            });
    }

    if (
        Date.now() >
        session.expiresAt
    ) {

        doctorSessions.delete(
            token
        );

        return res
            .status(401)
            .json({
                success: false,
                message:
                    "انتهت الجلسة"
            });
    }

    const database =
        readDatabase();

    const doctor =
        database.doctors.find(
            item =>
                Number(item.id) ===
                Number(session.doctorId)
        );

    if (!doctor) {

        doctorSessions.delete(
            token
        );

        return res
            .status(401)
            .json({
                success: false,
                message:
                    "الطبيب غير موجود"
            });
    }


    if (
        doctor.active === false ||
        doctor.status === "pending" ||
        doctor.status === "rejected"
    ) {

        doctor.online = false;

        doctorSessions.delete(token);

        return res
            .status(403)
            .json({
                success: false,
                message:
                    "حساب الطبيب غير مفعل أو لم تتم الموافقة عليه"
            });
    }

    req.doctor = doctor;
    req.token = token;

    next();
}


/* ============================================================
   DOCTOR FCM TOKEN REGISTRATION
============================================================ */

app.post(
    "/api/doctor/fcm-token",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const token =
                typeof req.body?.token === "string"
                    ? req.body.token.trim()
                    : "";

            if (!token || token.length > 4096) {
                return res.status(400).json({
                    success: false,
                    message: "رمز الإشعارات غير صالح"
                });
            }

            const database = readDatabase();

            const doctor = database.doctors.find(
                item =>
                    Number(item.id) ===
                    Number(req.doctor.id)
            );

            if (!doctor) {
                return res.status(404).json({
                    success: false,
                    message: "الطبيب غير موجود"
                });
            }

            const tokens = Array.isArray(doctor.fcmTokens)
                ? doctor.fcmTokens.filter(
                    item =>
                        typeof item === "string" &&
                        item.length > 0
                )
                : [];

            // Avoid storing the same device token twice.
            doctor.fcmTokens = [
                token,
                ...tokens.filter(item => item !== token)
            ].slice(0, 5);

            
const saveResult = await saveDatabase(database);

if (saveResult === false) {
    return res.status(500).json({
        success: false,
        message: "تعذر حفظ تسجيل جهاز الإشعارات"
    });
}

return res.json({
    success: true,
    message: "تم تسجيل جهاز الإشعارات بنجاح"
});

            
        } catch (error) {
            console.error(
                "Doctor FCM token registration failed:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "تعذر تسجيل جهاز الإشعارات"
            });
        }
    }
);

// ============================================================
// HOME
// ============================================================

app.get(
    "/",
    (req, res) => {

        const indexFile =
            path.join(
                __dirname,
                "public",
                "index.html"
            );

        if (
            fs.existsSync(indexFile)
        ) {

            return res.sendFile(
                indexFile
            );
        }

        res.json({
            success: true,
            app: "TABIBK",
            message:
                "سيرفر طبيبك يعمل بنجاح 🩺",
            version: "1.0.0",
            status: "online"
        });
    }
);

// ============================================================
// PUBLIC - WILAYAS
// ============================================================

app.get(
    "/api/wilayas",
    (req, res) => {

        const wilayas =
            WILAYAS_DATA.map(
                wilaya => ({
                    id: wilaya.code,
                    name: wilaya.name,
                    municipalities:
                        (wilaya.communes || []).map(
                            commune =>
                                typeof commune === "string"
                                    ? commune
                                    : commune.name
                        )
                })
            );

        res.json({
            success: true,
            count: wilayas.length,
            wilayas
        });

    }
);

// ============================================================
// PUBLIC - MUNICIPALITIES BY WILAYA
// ============================================================

app.get(
    "/api/wilayas/:id/municipalities",
    (req, res) => {

        const wilayaId =
            String(req.params.id).trim();

        const wilaya =
            WILAYAS_DATA.find(
                item =>
                    String(item.code).trim() ===
                    wilayaId
            );

        if(!wilaya){

            return res.status(404).json({
                success: false,
                message: "الولاية غير موجودة"
            });

        }

        const municipalities =
            (wilaya.communes || []).map(
                commune =>
                    typeof commune === "string"
                        ? commune
                        : commune.name
            );

        res.json({
            success: true,
            wilaya: {
                id: wilaya.code,
                name: wilaya.name
            },
            count: municipalities.length,
            municipalities
        });

    }
);


// ============================================================
// PUBLIC - APPROVED DOCTOR ADS
// ============================================================

function isValidDoctorAdDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) {
        return false;
    }
    const parsed = new Date(String(value) + "T00:00:00.000Z");
    return !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === value;
}

app.get("/api/doctor-ads", (req, res) => {
    const database = readDatabase();
    const dateParts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Algiers",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());
    const dateValues = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
    const today = dateValues.year + "-" + dateValues.month + "-" + dateValues.day;

    const doctorAds = database.doctorAds
        .filter(ad => {
            const doctor = database.doctors.find(
                item => Number(item.id) === Number(ad.doctorId)
            );
            return ad.status === "approved" &&
                ad.startDate <= today &&
                ad.endDate >= today &&
                doctor &&
                doctor.active !== false;
        })
        .map(ad => {
            const doctor = database.doctors.find(
                item => Number(item.id) === Number(ad.doctorId)
            );
            return {
                id: ad.id,
                type: "doctor",
                emoji: ad.emoji || "🩺",
                title: ad.title,
                description: ad.description,
                startDate: ad.startDate,
                endDate: ad.endDate,
                doctor: {
                    id: doctor.id,
                    name: doctor.name,
                    specialty: doctor.specialty,
                    wilaya: doctor.wilaya,
                    municipality: doctor.municipality
                },
                createdAt: ad.createdAt
            };
        });

    const adminAds = database.adminAds
        .filter(ad => ad.active === true)
        .map(ad => ({
            id: ad.id,
            type: "admin",
            title: ad.title,
            description: ad.description,
            icon: ad.icon || "📢",
            theme: ad.theme,
            createdAt: ad.createdAt
        }));

    const ads = [...doctorAds, ...adminAds]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.json({ success: true, ads });
});

// ============================================================
// PUBLIC - ALL DOCTORS
// ============================================================

app.get(
    "/api/doctors",
    (req, res) => {

        const database =
            readDatabase();

        const selectedWilaya =
            String(
                req.query.wilaya || ""
            ).trim();

        const selectedMunicipality =
            String(
                req.query.municipality || ""
            ).trim();

        let doctors =
            database.doctors
                .filter(
                    doctor =>
                        doctor.active !== false
                );

        // ----------------------------------------------------
        // FILTER BY WILAYA
        // ----------------------------------------------------

        if(selectedWilaya){

            doctors =
                doctors.filter(
                    doctor =>
                        String(
                            doctor.wilaya || ""
                        ).trim() ===
                        selectedWilaya
                );

        }

        // ----------------------------------------------------
        // FILTER BY MUNICIPALITY
        // ----------------------------------------------------

        if(selectedMunicipality){

            doctors =
                doctors.filter(
                    doctor =>
                        String(
                            doctor.municipality || ""
                        ).trim() ===
                        selectedMunicipality
                );

        }

        doctors =
    doctors.map(
        doctor => {

                        // ----------------------------------------------------
            // UPCOMING APPOINTMENT + QUEUE
            // ----------------------------------------------------

            const doctorAppointments =
                database.appointments.filter(
                    appointment =>
                        Number(
                            appointment.doctorId
                        ) === Number(
                            doctor.id
                        ) &&
                        ![
                            "completed",
                            "cancelled",
                            "rejected"
                        ].includes(
                            String(
                                appointment.status || ""
                            ).toLowerCase()
                        )
                );

          const now =
    Date.now();

const upcomingAppointments =
    doctorAppointments
        .filter(
            appointment => {

                if(
                    !appointment.date ||
                    !appointment.time
                ){
                    return false;
                }

                const appointmentDate =
                    new Date(
                        String(
                            appointment.date
                        ) +
                        "T" +
                        String(
                            appointment.time
                        ) +
                        ":00+01:00"
                    );

                return (
                    !Number.isNaN(
                        appointmentDate.getTime()
                    ) &&
                    appointmentDate.getTime() >= now
                );
            }
        )
        .sort(
            (a, b) => {

                const dateA =
                    new Date(
                        String(a.date) +
                        "T" +
                        String(a.time) +
                        ":00+01:00"
                    ).getTime();

                const dateB =
                    new Date(
                        String(b.date) +
                        "T" +
                        String(b.time) +
                        ":00+01:00"
                    ).getTime();

                return dateA - dateB;
            }
        );

const nextAppointment =
    upcomingAppointments.length
        ? upcomingAppointments[0]
        : null;

            const queueCount =
    upcomingAppointments.filter(
        appointment =>
            [
                "pending",
                "confirmed",
                "accepted",
                "started",
                "waiting"
            ].includes(
                String(
                    appointment.status || ""
                ).toLowerCase()
            )
    ).length;

            const ratings =
                database.appointments.filter(
                    appointment =>
                        Number(
                            appointment.doctorId
                        ) === Number(
                            doctor.id
                        ) &&
                        appointment.status ===
                            "completed" &&
                        Number.isInteger(
                            Number(
                                appointment.doctorRating
                            )
                        ) &&
                        Number(
                            appointment.doctorRating
                        ) >= 1 &&
                        Number(
                            appointment.doctorRating
                        ) <= 5
                );


            const ratingCount =
                ratings.length;


            const ratingTotal =
                ratings.reduce(
                    (
                        sum,
                        appointment
                    ) =>
                        sum +
                        Number(
                            appointment.doctorRating
                        ),
                    0
                );


            const rating =
                ratingCount > 0
                    ? Number(
                        (
                            ratingTotal /
                            ratingCount
                        ).toFixed(1)
                    )
                    : 0;


           return {

    ...cleanPublicDoctor(
        doctor
    ),

    rating,
               
    ratingCount,

    nextAppointment:
    nextAppointment
        ? {
            date:
                nextAppointment.date ||
                null,

            time:
                nextAppointment.time ||
                null,

            bookingNumber:
                nextAppointment.bookingNumber ||
                null,

            status:
                nextAppointment.status ||
                null
        }
        : null,
    queueCount

};

        }
    );

        res.json({
            success: true,
            count: doctors.length,
            doctors
        });

    }
);

// ============================================================
// PUBLIC - SINGLE DOCTOR
// ============================================================

app.get(
    "/api/doctors/:id",
    (req, res) => {

        const database =
            readDatabase();

        const doctor =
            database.doctors.find(
                item =>
                    Number(item.id) ===
                    Number(req.params.id) &&
                    item.active !== false
            );

        if (!doctor) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الطبيب غير موجود"
                });
        }

        res.json({
            success: true,
            doctor:
                cleanPublicDoctor(
                    doctor
                )
        });
    }
);

// ============================================================
// DOCTOR SELF REGISTRATION
// ============================================================

app.post(
    "/api/doctor/register",
    async (req, res) => {

        try {

            const {
                name,
                gender,
                specialty,
                wilaya,
                municipality,
                phone,
                whatsapp,
                duration,
                password,
                loginPassword,
                fcmToken
                } = req.body;


            // ------------------------------------------------
            // REQUIRED FIELDS
            // ------------------------------------------------

            const submittedPassword = password || loginPassword;

            if (
                !name ||
                !specialty ||
                !wilaya ||
                !municipality ||
                !phone ||
                !submittedPassword
            ) {

                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "الاسم والتخصص والولاية والبلدية والهاتف وكلمة المرور مطلوبة"
                    });

            }


            if (
                String(submittedPassword).length < 8 ||
                !String(submittedPassword).trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message: "كلمة المرور يجب أن تتكون من 8 أحرف على الأقل"
                });
            }

            const database =
                readDatabase();


            // ------------------------------------------------
            // NORMALIZE PHONE NUMBERS
            // ------------------------------------------------

            const normalizedPhone =
                normalizePhone(
                    phone
                );

            const normalizedWhatsapp =
                normalizePhone(
                    whatsapp ||
                    phone
                );


            // ------------------------------------------------
            // CHECK DUPLICATE PHONE
            // ------------------------------------------------

            const duplicate =
                database.doctors.find(
                    doctor => {

                        const existingPhone =
                            normalizePhone(
                                doctor.phone
                            );

                        const existingWhatsapp =
                            normalizePhone(
                                doctor.whatsapp
                            );

                        return (
                            existingPhone ===
                                normalizedPhone ||

                            existingWhatsapp ===
                                normalizedPhone ||

                            existingPhone ===
                                normalizedWhatsapp ||

                            existingWhatsapp ===
                                normalizedWhatsapp
                        );

                    }
                );


            if (duplicate) {

                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "رقم الهاتف موجود مسبقا"
                    });

            }


            // ------------------------------------------------
            // CREATE PENDING DOCTOR
            // ------------------------------------------------

            const hashedPassword = await hashDoctorPassword(submittedPassword);

            const submittedFcmToken =
            typeof fcmToken === "string" &&
            fcmToken.trim().length > 0 &&
            fcmToken.trim().length <= 4096
            ? fcmToken.trim()
           : "";

            // التأكد من وصول رمز الإشعارات من تطبيق أندرويد
const isTabibkAndroid =
    String(req.headers["user-agent"] || "")
        .includes("TABIBK-Android");

if (isTabibkAndroid && !submittedFcmToken) {
    return res.status(400).json({
        success: false,
        message: "لم يتم تجهيز إشعارات الهاتف، يرجى المحاولة مجدداً."
    });
}

            const doctor = {

                id:
                    generateId(
                        database.doctors
                    ),

                name:
                    String(
                        name
                    ).trim(),

                gender:
                    String(
                        gender ||
                        "male"
                    ).trim(),

                specialty:
                    String(
                        specialty
                    ).trim(),

                wilaya:
                    String(
                        wilaya
                    ).trim(),

                municipality:
                    String(
                        municipality
                    ).trim(),

                phone:
                    normalizedPhone,

                whatsapp:
                    normalizedWhatsapp,

                duration:
                    Number(
                        duration
                    ) || 15,

                // الطبيب الجديد ينتظر موافقة الإدارة
                status:
                    "pending",

                // لا يمكنه استعمال المنصة قبل الموافقة
                active:
                    false,

                online:
                    false,
fcmTokens:
    submittedFcmToken
        ? [submittedFcmToken]
        : [],
                loginPassword:
                    hashedPassword,

                workingHours: {

                    enabled: true,

                    days: [
                        0,
                        1,
                        2,
                        3,
                        4
                    ],

                    open:
                        "08:00",

                    close:
                        "17:00"

                },

                vacation: {

                    enabled:
                        false,

                    startDate:
                        "",

                    endDate:
                        ""

                },

                createdAt:
                    new Date().toISOString()

            };


            database.doctors.push(
    doctor
);

const saveResult = await saveDatabase(database);

if (saveResult === false) {
    return res.status(500).json({
        success: false,
        message: "تعذر حفظ طلب التسجيل، يرجى المحاولة لاحقًا"
    });
}

// ------------------------------------------------
// CREATE ADMIN NOTIFICATION FOR NEW DOCTOR
// ------------------------------------------------

if (!Array.isArray(database.adminNotifications)) {
    database.adminNotifications = [];
}

const adminNotification = {
    id: Date.now(),
    doctorId: Number(doctor.id) || 0,
    title: "طلب تسجيل طبيب جديد",
    message:
        `الطبيب ${doctor.name} — ${doctor.specialty}، ${doctor.wilaya}`,
    type: "new_doctor_registration",
    read: false,
    createdAt: new Date().toISOString()
};

database.adminNotifications.unshift(
    adminNotification
);

// Keep the most recent 200 admin notifications.
database.adminNotifications =
    database.adminNotifications.slice(0, 200);

const notificationSaveResult =
    await saveDatabase(database);

if (notificationSaveResult === false) {
    console.error(
        "Failed to save new doctor admin notification."
    );
} else {
    try {
        await sendAdminPushNotification({
            type: "new_doctor_registration",
            doctorId: doctor.id,
            title: adminNotification.title,
            message: adminNotification.message
        });
    } catch (notificationError) {
        console.error(
            "Failed to send new doctor admin push:",
            notificationError.message
        );
    }
}
            
// ------------------------------------------------
// RESPONSE
// ------------------------------------------------

            res
                .status(201)
                .json({

                    success: true,

                    message:
                        "تم إرسال طلب التسجيل بنجاح، الحساب في انتظار موافقة الإدارة",

                    status:
                        "pending",

                    doctor:
                        cleanDoctor(
                            doctor
                        )

                });


        } catch (error) {

            console.error(
                "خطأ في تسجيل الطبيب:",
                error
            );


            res
                .status(500)
                .json({

                    success: false,

                    message:
                        "حدث خطأ أثناء إرسال طلب التسجيل"

                });

        }

    }
);
// ============================================================
// DOCTOR LOGIN
// ============================================================

app.post(
    "/api/doctor/login",
    async (req, res) => {
      
        try {

            const {
                phone,
                password
            } = req.body;

            if (
                !phone ||
                !password
            ) {

                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "رقم الهاتف وكلمة المرور مطلوبان"
                    });
            }

            const database =
                readDatabase();

            const normalizedPhone =
                normalizePhone(
                    phone
                );

            const doctor =
                database.doctors.find(
                    item => {

                        const doctorPhone =
                            normalizePhone(
                                item.phone
                            );

                        const doctorWhatsapp =
                            normalizePhone(
                                item.whatsapp
                            );

                        return (
                            doctorPhone ===
                                normalizedPhone ||
                            doctorWhatsapp ===
                                normalizedPhone
                        );
                    }
                );

            if (!doctor) {

                return res
                    .status(401)
                    .json({
                        success: false,
                        message:
                            "بيانات الدخول غير صحيحة"
                    });
            }

            
            if (doctor.status === "pending") {
                return res.status(403).json({
                    success: false,
                    message: "طلب التسجيل في انتظار موافقة الإدارة"
                });
            }

            if (doctor.status === "rejected") {
                return res.status(403).json({
                    success: false,
                    message: "تم رفض طلب تسجيل الطبيب من طرف الإدارة"
                });
            }

            if (
                doctor.status !== "approved" ||
                doctor.active === false
            ) {
                return res.status(403).json({
                    success: false,
                    message: "حساب الطبيب غير مفعل أو لم تتم الموافقة عليه"
                });
            }
            const doctorPassword =
                getDoctorPassword(
                    doctor
                );

            const passwordIsValid = await verifyDoctorPassword(
                password,
                doctorPassword
            );

            if (!passwordIsValid) {

                return res
                    .status(401)
                    .json({
                        success: false,
                        message:
                            "بيانات الدخول غير صحيحة"
                    });
            }

            // Upgrade legacy plaintext passwords after a successful login.
            if (!String(doctorPassword).startsWith(PASSWORD_HASH_PREFIX + "$")) {
                doctor.loginPassword = await hashDoctorPassword(password);
                delete doctor.password;
            }

            const token =
                createDoctorToken();

            const expiresAt =
                Date.now() +
                (
                    DOCTOR_SESSION_DAYS *
                    24 *
                    60 *
                    60 *
                    1000
                );

            doctorSessions.set(
                token,
                {
                    doctorId:
                        doctor.id,
                    expiresAt
                }
            );

            doctor.lastLoginAt =
                new Date().toISOString();

            doctor.online = true;

            saveDatabase(
                database
            );

            res.json({

                success: true,

                token,

                expiresAt,

                doctor:
                    cleanDoctor(
                        doctor
                    )

            });

        } catch (error) {

            console.error(
                "Doctor login error:",
                error
            );

            res
                .status(500)
                .json({
                    success: false,
                    message:
                        "حدث خطأ أثناء تسجيل الدخول"
                });
        }
    }
);

// ============================================================
// DOCTOR — CHANGE PASSWORD
// ============================================================

app.post(
    "/api/doctor/change-password",
    checkDoctorAuth,
    async (req, res) => {

        try {

            const {
                currentPassword,
                newPassword,
                confirmPassword
            } = req.body || {};

            // Validate required fields.
            if (
                typeof currentPassword !== "string" ||
                typeof newPassword !== "string" ||
                typeof confirmPassword !== "string" ||
                !currentPassword ||
                !newPassword ||
                !confirmPassword
            ) {

                return res.status(400).json({
                    success: false,
                    message: "يرجى ملء جميع حقول كلمة المرور"
                });

            }

            // Enforce password length.
            if (
                newPassword.length < 8 ||
                newPassword.length > 128
            ) {

                return res.status(400).json({
                    success: false,
                    message: "كلمة المرور الجديدة يجب أن تكون بين 8 و128 حرفًا"
                });

            }

            // Confirm the new password.
            if (newPassword !== confirmPassword) {

                return res.status(400).json({
                    success: false,
                    message: "تأكيد كلمة المرور الجديدة غير متطابق"
                });

            }

            // Prevent reusing the current password.
            if (newPassword === currentPassword) {

                return res.status(400).json({
                    success: false,
                    message: "اختر كلمة مرور جديدة مختلفة عن الحالية"
                });

            }

            const database = readDatabase();

            const doctor = database.doctors.find(
                item =>
                    Number(item.id) === Number(req.doctor.id)
            );

            if (!doctor) {

                return res.status(404).json({
                    success: false,
                    message: "حساب الطبيب غير موجود"
                });

            }

            // Verify the current password using TABIBK's existing helper.
            const storedPassword = getDoctorPassword(doctor);

            const currentPasswordIsValid =
                await verifyDoctorPassword(
                    currentPassword,
                    storedPassword
                );

            if (!currentPasswordIsValid) {

                return res.status(401).json({
                    success: false,
                    message: "كلمة المرور الحالية غير صحيحة"
                });

            }

            // Keep the previous values in case persistence fails.
            const hadPassword =
                Object.prototype.hasOwnProperty.call(
                    doctor,
                    "password"
                );

            const previousPassword = doctor.password;

            const hadLoginPassword =
                Object.prototype.hasOwnProperty.call(
                    doctor,
                    "loginPassword"
                );

            const previousLoginPassword =
                doctor.loginPassword;

            // Use TABIBK's existing scrypt password hashing.
            doctor.loginPassword =
                await hashDoctorPassword(newPassword);

            delete doctor.password;

            // Do not report success unless the database write succeeds.
            const saveResult = await saveDatabase(database);

            if (saveResult === false) {

                if (hadPassword) {
                    doctor.password = previousPassword;
                } else {
                    delete doctor.password;
                }

                if (hadLoginPassword) {
                    doctor.loginPassword = previousLoginPassword;
                } else {
                    delete doctor.loginPassword;
                }

                // Restore the in-memory snapshot as well.
                databaseCache = normalizeDatabase(database);

                // Attempt to persist the restored state.
                await saveDatabase(database);

                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ كلمة المرور. حاول مرة أخرى"
                });

            }

            // Invalidate other sessions for this doctor.
            // Keep the current session active.
            for (const [token, session] of doctorSessions.entries()) {

                if (
                    Number(session.doctorId) === Number(doctor.id) &&
                    token !== req.token
                ) {
                    doctorSessions.delete(token);
                }

            }

            return res.json({
                success: true,
                message: "تم تغيير كلمة المرور بنجاح"
            });

        } catch (error) {

            console.error(
                "Doctor change password error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء تغيير كلمة المرور"
            });

        }

    }
);

// ============================================================
// DOCTOR LOGOUT
// ============================================================

app.post(
    "/api/doctor/logout",
    checkDoctorAuth,
    (req, res) => {

        doctorSessions.delete(
            req.token
        );

        const database =
            readDatabase();

        const doctor =
            database.doctors.find(
                item =>
                    Number(item.id) ===
                    Number(req.doctor.id)
            );

        if (doctor) {

            doctor.online = false;

            doctor.lastLogoutAt =
                new Date().toISOString();

            saveDatabase(
                database
            );
        }

        res.json({
            success: true,
            message:
                "تم تسجيل الخروج بنجاح"
        });
    }
);

// ============================================================
// DOCTOR ME
// ============================================================

app.get(
    "/api/doctor/me",
    checkDoctorAuth,
    (req, res) => {

        res.json({
            success: true,
            doctor:
                cleanDoctor(
                    req.doctor
                )
        });
    }
);

// ============================================================
// DOCTOR PROFESSIONAL PROFILE - UPDATE
// ============================================================

app.put(
    "/api/doctor/profile",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const database = readDatabase();
            const doctor = database.doctors.find(
                item => Number(item.id) === Number(req.doctor.id)
            );

            if (!doctor) {
                return res.status(404).json({
                    success: false,
                    message: "حساب الطبيب غير موجود"
                });
            }

            const body = req.body || {};
            const fields = [
                ["clinicName", "اسم العيادة", 120],
                ["address", "عنوان العيادة", 240],
                ["bio", "نبذة مهنية", 800]
            ];

            for (const [key, label, maxLength] of fields) {
                if (body[key] !== undefined) {
                    if (typeof body[key] !== "string" || body[key].trim().length > maxLength) {
                        return res.status(400).json({
                            success: false,
                            message: label + " غير صالح أو يتجاوز الحد المسموح"
                        });
                    }
                    doctor[key] = body[key].trim();
                }
            }

            if (body.consultationPrice !== undefined) {
                const rawPrice = String(body.consultationPrice ?? "").trim();
                if (rawPrice === "") {
                    doctor.consultationPrice = null;
                } else {
                    const price = Number(rawPrice);
                    if (!Number.isFinite(price) || price < 0 || price > 1000000) {
                        return res.status(400).json({
                            success: false,
                            message: "سعر الاستشارة غير صحيح"
                        });
                    }
                    doctor.consultationPrice = Math.round(price);
                }
            }

            if (body.experienceYears !== undefined) {
                const rawYears = String(body.experienceYears ?? "").trim();
                if (rawYears === "") {
                    doctor.experienceYears = null;
                } else {
                    const years = Number(rawYears);
                    if (!Number.isInteger(years) || years < 0 || years > 70) {
                        return res.status(400).json({
                            success: false,
                            message: "سنوات الخبرة يجب أن تكون بين 0 و70"
                        });
                    }
                    doctor.experienceYears = years;
                }
            }

            if (body.services !== undefined) {
                const incoming = Array.isArray(body.services)
                    ? body.services
                    : String(body.services || "").split(/\r?\n/);

                if (incoming.length > 10 || incoming.some(item =>
                    typeof item !== "string" || item.trim().length > 80
                )) {
                    return res.status(400).json({
                        success: false,
                        message: "الخدمات غير صالحة (10 خدمات كحد أقصى)"
                    });
                }

                doctor.services = [...new Set(
                    incoming.map(item => item.trim()).filter(Boolean)
                )].slice(0, 10);
            }

            if (body.photoUrl !== undefined) {
                const photoUrl = String(body.photoUrl || "").trim();
                if (photoUrl.length > 1000) {
                    return res.status(400).json({
                        success: false,
                        message: "رابط الصورة طويل جدًا"
                    });
                }
                if (photoUrl) {
                    let parsedPhotoUrl;
                    try { parsedPhotoUrl = new URL(photoUrl); } catch {}
                    if (!parsedPhotoUrl || parsedPhotoUrl.protocol !== "https:") {
                        return res.status(400).json({
                            success: false,
                            message: "يجب إدخال رابط صورة آمن يبدأ بـ https"
                        });
                    }
                }
                doctor.photoUrl = photoUrl || "";
            }

            doctor.profileUpdatedAt = new Date().toISOString();
            await saveDatabase(database);

            return res.json({
                success: true,
                message: "تم حفظ الملف المهني بنجاح",
                doctor: cleanDoctor(doctor)
            });
        } catch (error) {
            console.error("Doctor professional profile update:", error);
            return res.status(500).json({
                success: false,
                message: "تعذر حفظ الملف المهني حالياً"
            });
        }
    }
);

// ============================================================
// DOCTOR DASHBOARD PROFESSIONAL STATISTICS
// ============================================================

app.get(
    "/api/doctor/dashboard-stats",
    checkDoctorAuth,
    (req, res) => {
        const database = readDatabase();
        const doctorId = Number(req.doctor.id);
        const appointments = (database.appointments || []).filter(
            item => Number(item.doctorId) === doctorId
        );
        const countStatus = status => appointments.filter(
            item => String(item.status || "").toLowerCase() === status
        ).length;
        const ratings = appointments
            .filter(item =>
                String(item.status || "").toLowerCase() === "completed" &&
                Number.isInteger(Number(item.doctorRating)) &&
                Number(item.doctorRating) >= 1 &&
                Number(item.doctorRating) <= 5
            )
            .map(item => Number(item.doctorRating));
        const averageRating = ratings.length
            ? Number((ratings.reduce((sum, value) => sum + value, 0) / ratings.length).toFixed(1))
            : 0;

        res.json({
            success: true,
            stats: {
                totalAppointments: appointments.length,
                completedAppointments: countStatus("completed"),
                waitingAppointments: countStatus("pending") + countStatus("confirmed") + countStatus("accepted"),
                ratingCount: ratings.length,
                averageRating
            }
        });
    }
);

// ============================================================
// WORKING HOURS - GET
// ============================================================

app.get(
    "/api/doctor/working-hours",
    checkDoctorAuth,
    (req, res) => {

        const doctor =
            req.doctor;

        res.json({

            success: true,

            workingHours:
                doctor.workingHours || {

                    enabled: true,

                    days: [
                        0,
                        1,
                        2,
                        3,
                        4
                    ],

                    open: "08:00",

                    close: "17:00"

                }

        });
    }
);

// ============================================================
// WORKING HOURS - UPDATE
// ============================================================

app.put(
    "/api/doctor/working-hours",
    checkDoctorAuth,
    (req, res) => {

        const {
            enabled,
            days,
            open,
            close
        } = req.body;

        if (
            typeof enabled !==
            "boolean"
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "حالة أوقات العمل غير صحيحة"
                });
        }

        if (
            !Array.isArray(days) ||
            days.some(
                day =>
                    !Number.isInteger(
                        Number(day)
                    ) ||
                    Number(day) < 0 ||
                    Number(day) > 6
            )
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "أيام العمل غير صحيحة"
                });
        }

        const timeRegex =
            /^([01]\d|2[0-3]):([0-5]\d)$/;

        if (
            !timeRegex.test(
                String(open || "")
            ) ||
            !timeRegex.test(
                String(close || "")
            )
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "وقت العمل غير صحيح"
                });
        }

        if (
            String(open) >=
            String(close)
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "وقت الإغلاق يجب أن يكون بعد وقت الفتح"
                });
        }

        const database =
            readDatabase();

        const doctor =
            database.doctors.find(
                item =>
                    Number(item.id) ===
                    Number(req.doctor.id)
            );

        doctor.workingHours = {

            enabled,

            days:
                days.map(
                    Number
                ),

            open:
                String(open),

            close:
                String(close)

        };

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم حفظ أوقات العمل",

            workingHours:
                doctor.workingHours

        });
    }
);

// ============================================================
// VACATION - GET
// ============================================================

app.get(
    "/api/doctor/vacation",
    checkDoctorAuth,
    (req, res) => {

        res.json({

            success: true,

            vacation:
                req.doctor.vacation || {

                    enabled: false,

                    startDate: "",

                    endDate: ""

                }

        });
    }
);


 // ============================================================
 // VACATION - UPDATE
 // ============================================================

app.put(
    "/api/doctor/vacation",
    checkDoctorAuth,
    async (req, res) => {

        try {

            const {
                enabled,
                startDate,
                endDate
            } = req.body;

            if (
                typeof enabled !== "boolean"
            ) {
                return res.status(400).json({
                    success: false,
                    message: "حالة العطلة غير صحيحة"
                });
            }

            if (enabled) {

                if (!startDate || !endDate) {
                    return res.status(400).json({
                        success: false,
                        message:
                            "يجب تحديد تاريخ بداية ونهاية العطلة"
                    });
                }

                const dateRegex =
                    /^\d{4}-\d{2}-\d{2}$/;

                if (
                    !dateRegex.test(String(startDate)) ||
                    !dateRegex.test(String(endDate)) ||
                    String(startDate) > String(endDate)
                ) {
                    return res.status(400).json({
                        success: false,
                        message:
                            "تحقق من تاريخ بداية ونهاية العطلة"
                    });
                }
            }

            const database = readDatabase();

            const doctor = database.doctors.find(
                item =>
                    Number(item.id) ===
                    Number(req.doctor.id)
            );

            if (!doctor) {
                return res.status(404).json({
                    success: false,
                    message: "لم يتم العثور على حساب الطبيب"
                });
            }

            const vacation = {
                enabled,
                startDate: startDate || "",
                endDate: endDate || ""
            };

            doctor.vacation = vacation;

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message:
                        "تعذر حفظ العطلة في قاعدة البيانات. حاول مجددًا."
                });
            }

            return res.json({
                success: true,
                message: "تم حفظ إعدادات العطلة",
                vacation: doctor.vacation
            });

        } catch (error) {

            console.error(
                "Save doctor vacation error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء حفظ إعدادات العطلة"
            });
        }
    }
);

// ============================================================
// DOCTOR ADS - OWN ADS
// ============================================================

app.get("/api/doctor/ads", checkDoctorAuth, (req, res) => {
    const database = readDatabase();
    const ads = database.doctorAds
        .filter(ad => Number(ad.doctorId) === Number(req.doctor.id))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.json({ success: true, ads });
});

app.post("/api/doctor/ads", checkDoctorAuth, async (req, res) => {
    try {
        const title = String(req.body?.title || "").trim();
        const description = String(req.body?.description || "").trim();
        const allowedEmojis = ["🩺", "🏥", "📅", "💊", "❤️", "🧪", "🦷", "👶", "🩻", "🌟", "📢"];
        const emoji = allowedEmojis.includes(String(req.body?.emoji || "")) ? String(req.body.emoji) : "🩺";
        const startDate = String(req.body?.startDate || "");
        const endDate = String(req.body?.endDate || "");
        if (!title || title.length > 100 || !description || description.length > 1000) {
            return res.status(400).json({
                success: false,
                message: "أدخل عنوانًا لا يتجاوز 100 حرف ووصفًا لا يتجاوز 1000 حرف"
            });
        }

        if (
            !isValidDoctorAdDate(startDate) ||
            !isValidDoctorAdDate(endDate) ||
            startDate > endDate
        ) {
            return res.status(400).json({
                success: false,
                message: "حدد تاريخ بداية ونهاية صحيحين للإعلان"
            });
        }

        const database = readDatabase();
        const ad = {
            id: crypto.randomBytes(12).toString("hex"),
            doctorId: Number(req.doctor.id),
            emoji,
            title,
            description,
            startDate,
            endDate,
            status: "pending",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        database.doctorAds.push(ad);
        const saveResult = await saveDatabase(database);

        if (saveResult === false) {
            return res.status(500).json({
                success: false,
                message: "تعذر حفظ الإعلان. حاول مجددًا."
            });
        }

        return res.status(201).json({
            success: true,
            message: "تم إرسال الإعلان إلى الإدارة للمراجعة",
            ad
        });
    } catch (error) {
        console.error("Create doctor ad error:", error);
        return res.status(500).json({
            success: false,
            message: "حدث خطأ أثناء إنشاء الإعلان"
        });
    }
});

app.put("/api/doctor/ads/:id", checkDoctorAuth, async (req, res) => {
    try {
        const database = readDatabase();
        const ad = database.doctorAds.find(item =>
            String(item.id) === String(req.params.id) &&
            Number(item.doctorId) === Number(req.doctor.id)
        );

        if (!ad) {
            return res.status(404).json({
                success: false,
                message: "الإعلان غير موجود"
            });
        }

        const title = String(req.body?.title || "").trim();
        const description = String(req.body?.description || "").trim();
        const allowedEmojis = ["🩺", "🏥", "📅", "💊", "❤️", "🧪", "🦷", "👶", "🩻", "🌟", "📢"];
        const emoji = allowedEmojis.includes(String(req.body?.emoji || "")) ? String(req.body.emoji) : "🩺";
        const startDate = String(req.body?.startDate || "");
        const endDate = String(req.body?.endDate || "");
        if (
            !title || title.length > 100 ||
            !description || description.length > 1000 ||
            !isValidDoctorAdDate(startDate) ||
            !isValidDoctorAdDate(endDate) ||
            startDate > endDate
        ) {
            return res.status(400).json({
                success: false,
                message: "تحقق من العنوان والوصف وتواريخ الإعلان"
            });
        }

        ad.emoji = emoji;
        ad.title = title;
        ad.description = description;
        ad.imageUrl = "";
        ad.startDate = startDate;
        ad.endDate = endDate;
        ad.status = "pending";
        ad.updatedAt = new Date().toISOString();

        const saveResult = await saveDatabase(database);
        if (saveResult === false) {
            return res.status(500).json({
                success: false,
                message: "تعذر حفظ التعديلات"
            });
        }

        return res.json({
            success: true,
            message: "تم تحديث الإعلان وإرساله للمراجعة من جديد",
            ad
        });
    } catch (error) {
        console.error("Update doctor ad error:", error);
        return res.status(500).json({
            success: false,
            message: "حدث خطأ أثناء تعديل الإعلان"
        });
    }
});

app.patch("/api/doctor/ads/:id/status", checkDoctorAuth, async (req, res) => {
    const status = String(req.body?.status || "");
    if (!["paused", "approved"].includes(status)) {
        return res.status(400).json({
            success: false,
            message: "الحالة المطلوبة غير مسموحة"
        });
    }

    const database = readDatabase();
    const ad = database.doctorAds.find(item =>
        String(item.id) === String(req.params.id) &&
        Number(item.doctorId) === Number(req.doctor.id)
    );

    if (!ad) {
        return res.status(404).json({
            success: false,
            message: "الإعلان غير موجود"
        });
    }

    if (status === "approved" && ad.status !== "paused") {
        return res.status(400).json({
            success: false,
            message: "لا يمكن إعادة تفعيل إعلان لم يكن متوقفًا"
        });
    }

    ad.status = status;
    ad.updatedAt = new Date().toISOString();
    const saveResult = await saveDatabase(database);

    if (saveResult === false) {
        return res.status(500).json({
            success: false,
            message: "تعذر تحديث حالة الإعلان"
        });
    }

    return res.json({ success: true, ad });
});

app.delete("/api/doctor/ads/:id", checkDoctorAuth, async (req, res) => {
    const database = readDatabase();
    const index = database.doctorAds.findIndex(item =>
        String(item.id) === String(req.params.id) &&
        Number(item.doctorId) === Number(req.doctor.id)
    );

    if (index === -1) {
        return res.status(404).json({
            success: false,
            message: "الإعلان غير موجود"
        });
    }

    database.doctorAds.splice(index, 1);
    const saveResult = await saveDatabase(database);

    if (saveResult === false) {
        return res.status(500).json({
            success: false,
            message: "تعذر حذف الإعلان"
        });
    }

    return res.json({ success: true, message: "تم حذف الإعلان" });
});

// ============================================================
// DOCTOR NOTIFICATIONS - GET
// ============================================================
// ============================================================
// DOCTOR NOTIFICATIONS - GET
// ============================================================

app.get(
    "/api/doctor/notifications",
    checkDoctorAuth,
    (req, res) => {

        const database =
            readDatabase();

        const notifications =
            database.notifications
                .filter(
                    notification =>
                        Number(
                            notification.doctorId
                        ) ===
                        Number(
                            req.doctor.id
                        )
                )
                .sort(
                    (a, b) =>
                        new Date(
                            b.createdAt
                        ) -
                        new Date(
                            a.createdAt
                        )
                )
                .slice(
                    0,
                    100
                );

        res.json({

            success: true,

            notifications

        });
    }
);

// ============================================================
// DOCTOR NOTIFICATION - MARK READ
// ============================================================

app.post(
    "/api/doctor/notifications/:id/read",
    checkDoctorAuth,
    (req, res) => {

        const database =
            readDatabase();

        const notification =
            database.notifications.find(
                item =>
                    Number(item.id) ===
                        Number(
                            req.params.id
                        ) &&
                    Number(
                        item.doctorId
                    ) ===
                        Number(
                            req.doctor.id
                        )
            );

        if (!notification) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الإشعار غير موجود"
                });
        }

        notification.read = true;

        notification.readAt =
            new Date().toISOString();

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم تحديد الإشعار كمقروء"

        });
    }
);

// ============================================================
// DOCTOR NOTIFICATION - DELETE ONE
// ============================================================

app.delete(
    "/api/doctor/notifications/:id",
    checkDoctorAuth,
    (req, res) => {

        const database =
            readDatabase();

        const notificationIndex =
            database.notifications.findIndex(
                notification =>
                    String(
                        notification.id
                    ) ===
                        String(
                            req.params.id
                        ) &&
                    Number(
                        notification.doctorId
                    ) ===
                        Number(
                            req.doctor.id
                        )
            );

        if (
            notificationIndex === -1
        ) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الإشعار غير موجود"
                });
        }

        database.notifications.splice(
            notificationIndex,
            1
        );

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم حذف الإشعار بنجاح"

        });
    }
);

// ============================================================
// DOCTOR NOTIFICATIONS - DELETE ALL
// ============================================================

app.delete(
    "/api/doctor/notifications",
    checkDoctorAuth,
    (req, res) => {

        const database =
            readDatabase();

        const doctorId =
            Number(
                req.doctor.id
            );

        const beforeCount =
            database.notifications.length;

        database.notifications =
            database.notifications.filter(
                notification =>
                    Number(
                        notification.doctorId
                    ) !== doctorId
            );

        const deletedCount =
            beforeCount -
            database.notifications.length;

        if (
            deletedCount > 0
        ) {
            saveDatabase(
                database
            );
        }

        res.json({

            success: true,

            message:
                deletedCount > 0
                    ? "تم حذف جميع الإشعارات بنجاح"
                    : "لا توجد إشعارات للحذف",

            deletedCount

        });
    }
);

// ============================================================
// PATIENT NOTIFICATIONS - GET
// ============================================================

app.get(
    "/api/patient/notifications",
    (req, res) => {

        const phone =
            normalizePhone(
                req.query.phone
            );

        if (!phone) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "رقم الهاتف مطلوب"
                });
        }

        const database =
            readDatabase();

        const notifications =
            database.notifications
                .filter(
    notification =>
        notification.doctorId === null &&
        normalizePhone(
            notification.patientPhone
        ) === phone
)
                .sort(
                    (a, b) =>
                        new Date(
                            b.createdAt
                        ) -
                        new Date(
                            a.createdAt
                        )
                )
                .slice(
                    0,
                    100
                );

        res.json({

            success: true,

            notifications

        });
    }
);

// ============================================================
// PATIENT UNREAD COUNT
// ============================================================

app.get(
    "/api/patient/notifications/unread-count",
    (req, res) => {

        const phone =
            normalizePhone(
                req.query.phone
            );

        if (!phone) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "رقم الهاتف مطلوب"
                });
        }

        const database =
            readDatabase();

        const count =
            database.notifications.filter(
                notification =>
                    normalizePhone(
                        notification.patientPhone
                    ) === phone &&
                    !notification.read
            ).length;

        res.json({

            success: true,

            count

        });
    }
);

// ============================================================
// PATIENT NOTIFICATION - MARK READ
// ============================================================

app.post(
    "/api/patient/notifications/:id/read",
    (req, res) => {

        const phone =
            normalizePhone(
                req.body.phone
            );

        if (!phone) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "رقم الهاتف مطلوب"
                });
        }

        const database =
            readDatabase();

        const notification =
            database.notifications.find(
                item =>
                    Number(item.id) ===
                        Number(
                            req.params.id
                        ) &&
                    normalizePhone(
                        item.patientPhone
                    ) === phone
            );

        if (!notification) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الإشعار غير موجود"
                });
        }

        notification.read = true;

        notification.readAt =
            new Date().toISOString();

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم تحديد الإشعار كمقروء"

        });
    }
);

// ============================================================
// CREATE APPOINTMENT
// ============================================================

app.post(
    "/api/appointments",
    async (req, res) => {

        try {

            const {

                patientName,
                patientPhone,
                patientAge,
                patientGender,
                reason,
                doctorId,
                date,
                time,
                notes

            } = req.body;

            if (
                !patientName ||
                !patientPhone ||
                !doctorId ||
                !date ||
                !time
            ) {

                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "الاسم والهاتف والطبيب والتاريخ والوقت مطلوبة"
                    });
            }

            const database =
                readDatabase();

            const doctor =
                database.doctors.find(
                    item =>
                        Number(item.id) ===
                        Number(doctorId)
                );

            if (!doctor) {

                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "الطبيب غير موجود"
                    });
            }

            if (
                doctor.active === false
            ) {

                return res
                    .status(403)
                    .json({
                        success: false,
                        message:
                            "الطبيب غير متاح حاليا"
                    });
            }

            // ------------------------------------------------
            // Working hours
            // ------------------------------------------------

            const workingHours =
                doctor.workingHours || {

                    enabled: true,

                    days: [
                        0,
                        1,
                        2,
                        3,
                        4
                    ],

                    open: "08:00",

                    close: "17:00"

                };

const appointmentDate =
    new Date(
        String(date) +
        "T" +
        String(time) +
        ":00+01:00"
    );

            if (
                Number.isNaN(
                    appointmentDate.getTime()
                )
            ) {

                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "التاريخ أو الوقت غير صحيح"
                    });
            }

            if (
                appointmentDate.getTime() <=
                Date.now()
            ) {

                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "لا يمكن حجز موعد في وقت مضى"
                    });
            }

            if (
                workingHours.enabled
            ) {

                // حساب يوم الأسبوع من تاريخ الحجز نفسه،
// دون التأثر بالتوقيت المحلي لخادم Render.
const [year, month, dayOfMonth] =
    String(date).split("-").map(Number);

const day = new Date(
    Date.UTC(year, month - 1, dayOfMonth)
).getUTCDay();

                if (
                    !workingHours.days
                        .map(Number)
                        .includes(day)
                ) {

                    return res
    .status(400)
    .json({
        success: false,
        notification: true,
        notificationType: "doctor_off_day",
        message:
            "الطبيب خارج أوقات العمل في هذا اليوم."
    });
                }

                if (
                    String(time) <
                        String(
                            workingHours.open
                        ) ||
                    String(time) >=
                        String(
                            workingHours.close
                        )
                ) {

                    return res
    .status(400)
    .json({
        success: false,
        notification: true,
        notificationType: "doctor_outside_hours",
        message:
            "الطبيب خارج أوقات العمل حاليًا، يرجى اختيار وقت آخر."
    });
                    
                }
            }

            // ------------------------------------------------
            // Vacation
            // ------------------------------------------------

            const vacation =
                doctor.vacation || {

                    enabled: false,

                    startDate: "",

                    endDate: ""

                };

            if (
                vacation.enabled &&
                vacation.startDate &&
                vacation.endDate &&
                String(date) >=
                    String(
                        vacation.startDate
                    ) &&
                String(date) <=
                    String(
                        vacation.endDate
                    )
            ) {

                return res
    .status(400)
    .json({
        success: false,
        notification: true,
        notificationType: "doctor_vacation",
        message:
            "الطبيب في عطلة خلال هذا التاريخ، يرجى اختيار تاريخ آخر."
    });
            }

            // ------------------------------------------------
            // Active statuses
            // ------------------------------------------------

            const activeStatuses = [

                "pending",
                "confirmed",
                "accepted",
                "started",
                "in_progress",
                "waiting"

            ];

            // ------------------------------------------------
            // Duplicate patient appointment
            // ------------------------------------------------

            const normalizedPatientPhone =
                normalizePhone(
                    patientPhone
                );

            const duplicatePatient =
                database.appointments.find(
                    appointment =>
                        Number(
                            appointment.doctorId
                        ) === Number(doctorId) &&

                        String(
                            appointment.date
                        ) === String(date) &&

                        String(
                            appointment.time
                        ) === String(time) &&

                        normalizePhone(
                            appointment.patientPhone
                        ) ===
                            normalizedPatientPhone &&

                        activeStatuses.includes(
                            appointment.status
                        )
                );

            if (
                duplicatePatient
            ) {

                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "لديك موعد محجوز مسبقا في هذا الوقت"
                    });
            }

            // ------------------------------------------------
            // Doctor time conflict
            // ------------------------------------------------

            const duplicateDoctor =
                database.appointments.find(
                    appointment =>
                        Number(
                            appointment.doctorId
                        ) === Number(doctorId) &&

                        String(
                            appointment.date
                        ) === String(date) &&

                        String(
                            appointment.time
                        ) === String(time) &&

                        activeStatuses.includes(
                            appointment.status
                        )
                );

            if (
                duplicateDoctor
            ) {

                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "هذا الوقت محجوز مسبقا"
                    });
            }

            // ------------------------------------------------
            // Queue number
            // ------------------------------------------------

            const sameDayAppointments =
                database.appointments.filter(
                    appointment =>
                        Number(
                            appointment.doctorId
                        ) === Number(doctorId) &&

                        String(
                            appointment.date
                        ) === String(date) &&

                        activeStatuses.includes(
                            appointment.status
                        )
                );

            const queueNumber =
                sameDayAppointments.length === 0
                    ? 1
                    : Math.max(
                        ...sameDayAppointments.map(
                            appointment =>
                                Number(
                                    appointment.queueNumber
                                ) || 0
                        )
                    ) + 1;

            // ------------------------------------------------
            // Create appointment
            // ------------------------------------------------

            
const bookingNumber =
    generateBookingNumber();

// مفتاح سري لربط جهاز المريض بهذا الحجز
const patientPushKey =
    crypto.randomBytes(32).toString("hex");

const patientPushKeyHash =
    crypto.createHash("sha256")
        .update(patientPushKey)
        .digest("hex");


            const appointment = {

                id:
                    generateId(
                        database.appointments
                    ),

                bookingNumber,

                patientPushKeyHash,

patientFcmTokens: [],

                patientName:
                    String(
                        patientName
                    ).trim(),

                patientPhone:
                    normalizedPatientPhone,

                patientAge:
                    patientAge ?? "",

                patientGender:
                    patientGender || "",

                reason:
                    reason || "",

                notes:
                    notes || "",

                doctorId:
                    Number(doctorId),

                doctorName:
                    doctor.name,

                doctorSpecialty:
                    doctor.specialty,

                date:
                    String(date),

                time:
                    String(time),

                queueNumber,

                status:
                    "pending",

                createdAt:
                    new Date().toISOString(),

                updatedAt:
                    new Date().toISOString()

            };

            database.appointments.push(
                appointment
            );

            // ------------------------------------------------
            // Doctor notification
            // ------------------------------------------------

            const doctorNotification = createNotification(
    database,
    {
        doctorId:
            doctor.id,

                    appointmentId:
                        appointment.id,

                    bookingNumber,

                    type:
                        "new_appointment",

                    title:
                        "حجز موعد جديد 🩺",

                    message:
    "لديك طلب حجز جديد من " +
    appointment.patientName +
    " بتاريخ " +
    appointment.date +
    " على الساعة " +
    appointment.time +
    "."
                }
            );

            // ------------------------------------------------
            // Patient notification
            // ------------------------------------------------

            createNotification(
                database,
                {

                    appointmentId:
                        appointment.id,

                    patientPhone:
                        appointment.patientPhone,

                    bookingNumber,

                    type:
                        "appointment_created",

                    title:
                        "تم إرسال طلب الحجز",

                    message:
    "تم تسجيل طلب موعدك مع " +
    doctor.name +
    ". رقم الحجز: " +
    bookingNumber

                }
            );


const saveResult = await saveDatabase(database);

if (saveResult === false) {
    return res.status(500).json({
        success: false,
        message: "تعذر حفظ الموعد، يرجى المحاولة مجددًا"
    });
}


try {
    await sendDoctorPushNotification(
        doctor,
        doctorNotification
    );
} catch (error) {
    console.error(
        "Doctor push notification error:",
        error.message
    );
}

const {
    patientPushKeyHash: _hiddenPushHash,
    patientFcmTokens: _hiddenFcmTokens,
    ...publicAppointment
} = appointment;

res
    .status(201)
    .json({
        success: true,
        message: "تم إرسال طلب الحجز بنجاح",
        bookingNumber,
        queueNumber,
        appointment: publicAppointment,
patientPushKey
    });

        } catch (error) {

            console.error(
                "Create appointment error:",
                error
            );

            res
                .status(500)
                .json({
                    success: false,
                    message:
                        "حدث خطأ أثناء إنشاء الموعد"
                });
        }
    }
);


/* ============================================================
   PATIENT FCM TOKEN REGISTRATION
   Securely associate a device with its appointment
============================================================ */

app.post(
    "/api/patient/fcm-token",
    async (req, res) => {
        try {
            const bookingNumber = String(
                req.body?.bookingNumber || ""
            ).trim();

            const pushKey = String(
                req.body?.pushKey || ""
            ).trim();

            const token = String(
                req.body?.token || ""
            ).trim();

            if (
                !bookingNumber ||
                !/^[a-f0-9]{64}$/i.test(pushKey) ||
                !token ||
                token.length > 4096
            ) {
                return res.status(400).json({
                    success: false,
                    message: "بيانات تسجيل الجهاز غير صحيحة"
                });
            }

            const database = readDatabase();

            const appointment =
                database.appointments.find(
                    item =>
                        String(item.bookingNumber) ===
                        bookingNumber
                );

            if (!appointment) {
                return res.status(404).json({
                    success: false,
                    message: "الحجز غير موجود"
                });
            }

            const savedHash = String(
                appointment.patientPushKeyHash || ""
            );

            if (!/^[a-f0-9]{64}$/i.test(savedHash)) {
                return res.status(403).json({
                    success: false,
                    message: "هذا الحجز لا يدعم تسجيل الجهاز"
                });
            }

            const expected = Buffer.from(savedHash, "hex");
            const received = Buffer.from(
                crypto.createHash("sha256")
                    .update(pushKey)
                    .digest("hex"),
                "hex"
            );

            if (
                expected.length !== received.length ||
                !crypto.timingSafeEqual(expected, received)
            ) {
                return res.status(403).json({
                    success: false,
                    message: "مفتاح الحجز غير صحيح"
                });
            }

            if (!Array.isArray(appointment.patientFcmTokens)) {
                appointment.patientFcmTokens = [];
            }

            appointment.patientFcmTokens =
                appointment.patientFcmTokens.filter(
                    item => typeof item === "string"
                );

            if (
                !appointment.patientFcmTokens.includes(token)
            ) {
                appointment.patientFcmTokens.push(token);
            }

            // Keep only the latest five device tokens.
            appointment.patientFcmTokens =
                appointment.patientFcmTokens.slice(-5);

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ تسجيل الجهاز"
                });
            }

            return res.json({
                success: true,
                message: "تم تسجيل جهاز المريض"
            });

        } catch (error) {
            console.error(
                "Patient FCM registration error:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "تعذر تسجيل جهاز المريض"
            });
        }
    }
);

// ============================================================
// TRACK APPOINTMENT
// ============================================================

app.get(
    "/api/appointments/:bookingNumber",
    (req, res) => {

        const database =
            readDatabase();

        const appointment =
            database.appointments.find(
                item =>
                    String(
                        item.bookingNumber
                    ) ===
                    String(
                        req.params.bookingNumber
                    )
            );

        if (!appointment) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "رقم الحجز غير موجود"
                });
        }

        const doctorId =
            Number(
                appointment.doctorId
            );

        const appointmentDate =
            String(
                appointment.date
            );

        // ----------------------------------------------------
        // Same doctor + same date
        // ----------------------------------------------------

        const sameDay =
            database.appointments
                .filter(
                    item =>
                        Number(
                            item.doctorId
                        ) === doctorId &&

                        String(
                            item.date
                        ) === appointmentDate
                )
                .sort(
                    (a, b) =>
                        Number(
                            a.queueNumber || 0
                        ) -
                        Number(
                            b.queueNumber || 0
                        )
                );

        // ----------------------------------------------------
        // Current turn
        //
        // 1. Started patient = current turn
        // 2. If nobody started yet = first waiting patient
        // 3. Otherwise = 0
        // ----------------------------------------------------

        const startedAppointment =
            sameDay.find(
                item =>
                    item.status ===
                    "started"
            );

        const waitingAppointments =
            sameDay.filter(
                item =>
                    item.status === "pending" ||
                    item.status === "confirmed" ||
                    item.status === "accepted"
            );

        let currentTurn = 0;

        if (startedAppointment) {

            currentTurn =
                Number(
                    startedAppointment.queueNumber
                );

        } else if (
            waitingAppointments.length > 0
        ) {

            currentTurn =
                Number(
                    waitingAppointments[0]
                        .queueNumber
                );

        }

        // ----------------------------------------------------
        // Patients before this patient
        // ----------------------------------------------------

        const patientsBefore =
            sameDay.filter(
                item =>
                    (
                        item.status ===
                            "pending" ||
                        item.status ===
                            "confirmed" ||
                        item.status ===
                            "accepted" ||
                        item.status ===
                            "started"
                    ) &&

                    Number(
                        item.queueNumber
                    ) <
                    Number(
                        appointment.queueNumber
                    )
            ).length;

        // ----------------------------------------------------
        // Next waiting patient
        // ----------------------------------------------------

        const nextAppointment =
            sameDay
                .filter(
                    item =>
                        (
                            item.status ===
                                "confirmed" ||
                            item.status ===
                                "accepted"
                        ) &&

                        Number(
                            item.queueNumber
                        ) >
                        Number(
                            appointment.queueNumber
                        )
                )
                .sort(
                    (a, b) =>
                        Number(
                            a.queueNumber
                        ) -
                        Number(
                            b.queueNumber
                        )
                )[0] || null;

        // ----------------------------------------------------
        // Doctor
        // ----------------------------------------------------

        const doctor =
            database.doctors.find(
                item =>
                    Number(item.id) ===
                    doctorId
            );

        // ----------------------------------------------------
        // Response
        // ----------------------------------------------------

        res.json({

            success: true,

            bookingNumber:
                appointment.bookingNumber,

            queueNumber:
                appointment.queueNumber,

            currentTurn,

            patientsBefore,

            nextQueue:
                nextAppointment
                    ? nextAppointment.queueNumber
                    : null,

            doctorName:
                doctor
                    ? doctor.name
                    : appointment.doctorName,

            status:
                appointment.status,

            date:
                appointment.date || null,

            
            time:
                appointment.time || null,

            appointment: (() => {
                const {
                    patientPushKeyHash,
                    patientFcmTokens,
                    ...publicAppointment
                } = appointment;

                return publicAppointment;
            })()

        });

    }
);
// ============================================================
// DOCTOR APPOINTMENTS
// ============================================================

app.get(
    "/api/doctors/:id/appointments",
    checkDoctorAuth,
    (req, res) => {

        if (
            Number(
                req.params.id
            ) !==
            Number(
                req.doctor.id
            )
        ) {

            return res
                .status(403)
                .json({
                    success: false,
                    message:
                        "غير مصرح"
                });
        }

        const database =
            readDatabase();

        const appointments =
            database.appointments
                .filter(
                    appointment =>
                        Number(
                            appointment.doctorId
                        ) ===
                        Number(
                            req.doctor.id
                        )
                )
                .sort(
                    (a, b) => {

                        const dateA =
    String(a.date) +
    " " +
    String(a.time);

const dateB =
    String(b.date) +
    " " +
    String(b.time);
                        return dateA.localeCompare(
                            dateB
                        );
                    }
                );

        res.json({

            success: true,

            appointments

        });
    }
);


/* ============================================================
   TABIBK — DELETE SELECTED DOCTOR APPOINTMENTS
   ============================================================ */

app.delete(
    "/api/doctor/appointments/selected",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const database = readDatabase();

            const doctorId = Number(req.doctor.id);

            const rawBookings = req.body?.bookingNumbers;

            if (
                !Array.isArray(rawBookings) ||
                rawBookings.length === 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "لم يتم تحديد أي موعد"
                });
            }

            const bookingNumbers = [
                ...new Set(
                    rawBookings
                        .map(value => String(value || "").trim())
                        .filter(Boolean)
                )
            ];

            if (
                bookingNumbers.length === 0 ||
                bookingNumbers.length !== rawBookings.length
            ) {
                return res.status(400).json({
                    success: false,
                    message: "قائمة المواعيد المحددة غير صالحة"
                });
            }

            const doctorAppointments =
                database.appointments.filter(
                    appointment =>
                        Number(appointment.doctorId) === doctorId
                );

            const selectedAppointments =
                bookingNumbers.map(bookingNumber =>
                    doctorAppointments.find(
                        appointment =>
                            String(appointment.bookingNumber) ===
                            bookingNumber
                    )
                );

            if (
                selectedAppointments.some(
                    appointment => !appointment
                )
            ) {
                return res.status(404).json({
                    success: false,
                    message:
                        "بعض المواعيد غير موجودة أو لا تخص حسابك؛ لم يُحذف أي موعد"
                });
            }

            const hasRatedAppointment =
                selectedAppointments.some(appointment => {
                    const rating = Number(
                        appointment.doctorRating
                    );

                    return (
                        Number.isInteger(rating) &&
                        rating >= 1 &&
                        rating <= 5
                    );
                });

            if (hasRatedAppointment) {
                return res.status(409).json({
                    success: false,
                    message:
                        "تتضمن القائمة موعدًا بتقييم محفوظ؛ أزل هذا الموعد من التحديد ثم أعد المحاولة. لم يُحذف أي موعد"
                });
            }


const selectedSet = new Set(bookingNumbers);

// التأكد من أن كل رقم حجز يخص موعدًا واحدًا فقط للطبيب
const selectedCounts = new Map();

for (const appointment of doctorAppointments) {
    const booking = String(
        appointment.bookingNumber || ""
    ).trim();

    if (selectedSet.has(booking)) {
        selectedCounts.set(
            booking,
            (selectedCounts.get(booking) || 0) + 1
        );
    }
}

const hasMissingOrDuplicateBooking =
    bookingNumbers.some(
        booking =>
            selectedCounts.get(booking) !== 1
    );

if (hasMissingOrDuplicateBooking) {
    return res.status(409).json({
        success: false,
        message:
            "توجد أرقام حجوزات مفقودة أو مكررة؛ لم يُحذف أي موعد"
    });
}

// تجهيز النتيجة دون تعديل قاعدة البيانات الأصلية أولًا
const remainingAppointments =
    database.appointments.filter(
        appointment =>
            Number(appointment.doctorId) !== doctorId ||
            !selectedSet.has(
                String(
                    appointment.bookingNumber || ""
                ).trim()
            )
    );

const deletedCount =
    database.appointments.length -
    remainingAppointments.length;

if (deletedCount !== bookingNumbers.length) {
    return res.status(409).json({
        success: false,
        message:
            "تعذر التحقق من جميع المواعيد؛ لم يُحذف أي موعد"
    });
}

database.appointments = remainingAppointments;

await saveDatabase(database);


            return res.json({
                success: true,
                message: `تم حذف ${deletedCount} موعد بنجاح`,
                deletedCount
            });

        } catch (error) {
            console.error(
                "خطأ في الحذف الجماعي للمواعيد:",
                error
            );

            return res.status(500).json({
                success: false,
                message:
                    "حدث خطأ أثناء حذف المواعيد المحددة"
            });
        }
    }
);

// ============================================================
// DELETE SINGLE DOCTOR APPOINTMENT
// ============================================================

app.delete(
    "/api/doctor/appointments/:bookingNumber",
    checkDoctorAuth,
    async (req, res) => {

        try {

            const database =
                readDatabase();

            const bookingNumber =
                String(
                    req.params.bookingNumber
                );

            const doctorId =
                Number(
                    req.doctor.id
                );

            const appointmentIndex =
                database.appointments.findIndex(
                    appointment =>
                        String(
                            appointment.bookingNumber
                        ) === bookingNumber &&
                        Number(
                            appointment.doctorId
                        ) === doctorId
                );

            if (
                appointmentIndex === -1
            ) {

                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "الموعد غير موجود"
                    });
            }

            
            const appointmentToDelete =
                database.appointments[
                    appointmentIndex
                ];

            const rating =
                Number(
                    appointmentToDelete.doctorRating
                );

            const hasSavedRating =
                Number.isInteger(rating) &&
                rating >= 1 &&
                rating <= 5;

            if (hasSavedRating) {
                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "لا يمكن حذف موعد يحتوي على تقييم محفوظ"
                    });
            }


            const deletedAppointment =
                database.appointments[
                    appointmentIndex
                ];

            database.appointments.splice(
                appointmentIndex,
                1
            );

            await saveDatabase(
                database
            );

            res.json({

                success: true,

                message:
                    "تم حذف الموعد بنجاح",

                bookingNumber:
                    deletedAppointment.bookingNumber

            });

        } catch (error) {

            console.error(
                "خطأ في حذف الموعد:",
                error
            );

            res
                .status(500)
                .json({

                    success: false,

                    message:
                        "حدث خطأ أثناء حذف الموعد"

                });
        }
    }
);


 // ============================================================
 // ACCEPT APPOINTMENT
 // ============================================================

app.post(
    "/api/appointments/:bookingNumber/accept",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const database = readDatabase();

            const appointment =
                database.appointments.find(
                    item =>
                        String(item.bookingNumber) ===
                            String(req.params.bookingNumber) &&
                        Number(item.doctorId) ===
                            Number(req.doctor.id)
                );

            if (!appointment) {
                return res.status(404).json({
                    success: false,
                    message: "الموعد غير موجود"
                });
            }

            if (appointment.status !== "pending") {
                return res.status(400).json({
                    success: false,
                    message:
                        "لا يمكن قبول هذا الموعد في حالته الحالية"
                });
            }

            appointment.status = "confirmed";
            appointment.confirmedAt =
                new Date().toISOString();
            appointment.updatedAt =
                new Date().toISOString();

            createNotification(database, {
                doctorId: null,
                appointmentId: appointment.id,
                patientPhone: appointment.patientPhone,
                bookingNumber: appointment.bookingNumber,
                type: "appointment_confirmed",
                title: "تم تأكيد موعدك ✅",
                message:
                    "تم تأكيد موعدك مع " +
                    req.doctor.name +
                    " بتاريخ " +
                    appointment.date +
                    " على الساعة " +
                    appointment.time +
                    "."
            });

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ تأكيد الموعد"
                });
            }

            try {
                await sendPatientPushNotification(
                    appointment,
                    {
                        type: "appointment_confirmed",
                        title: "تم تأكيد موعدك ✅",
                        message:
                            "تم تأكيد موعدك مع " +
                            req.doctor.name +
                            " بتاريخ " +
                            appointment.date +
                            " على الساعة " +
                            appointment.time +
                            "."
                    }
                );
            } catch (error) {
                console.error(
                    "Patient confirmation push error:",
                    error.message
                );
            }

            const {
                patientPushKeyHash,
                patientFcmTokens,
                ...publicAppointment
            } = appointment;

            return res.json({
                success: true,
                message: "تم قبول الموعد",
                appointment: publicAppointment
            });

        } catch (error) {
            console.error(
                "Accept appointment error:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء تأكيد الموعد"
            });
        }
    }
);


 // ============================================================
 // REJECT APPOINTMENT
 // ============================================================

app.post(
    "/api/appointments/:bookingNumber/reject",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const database = readDatabase();

            const appointment =
                database.appointments.find(
                    item =>
                        String(item.bookingNumber) ===
                            String(req.params.bookingNumber) &&
                        Number(item.doctorId) ===
                            Number(req.doctor.id)
                );

            if (!appointment) {
                return res.status(404).json({
                    success: false,
                    message: "الموعد غير موجود"
                });
            }

            const allowedStatuses = [
                "pending",
                "confirmed",
                "accepted"
            ];

            if (
                !allowedStatuses.includes(
                    appointment.status
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "لا يمكن رفض هذا الموعد في حالته الحالية"
                });
            }

            const reason = String(
                req.body?.reason || "لم يتم قبول الموعد"
            ).trim();

            appointment.status = "rejected";
            appointment.rejectionReason = reason;
            appointment.rejectedAt =
                new Date().toISOString();
            appointment.updatedAt =
                new Date().toISOString();

            createNotification(database, {
                doctorId: null,
                appointmentId: appointment.id,
                patientPhone: appointment.patientPhone,
                bookingNumber: appointment.bookingNumber,
                type: "appointment_rejected",
                title: "تم رفض الموعد",
                message:
                    "تم رفض موعدك مع " +
                    req.doctor.name +
                    ". السبب: " +
                    reason
            });

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ رفض الموعد"
                });
            }

            try {
                await sendPatientPushNotification(
                    appointment,
                    {
                        type: "appointment_rejected",
                        title: "تم رفض الموعد",
                        message:
                            "تم رفض موعدك مع " +
                            req.doctor.name +
                            ". السبب: " +
                            reason
                    }
                );
            } catch (error) {
                console.error(
                    "Patient rejection push error:",
                    error.message
                );
            }

            const {
                patientPushKeyHash,
                patientFcmTokens,
                ...publicAppointment
            } = appointment;

            return res.json({
                success: true,
                message: "تم رفض الموعد",
                appointment: publicAppointment
            });

        } catch (error) {
            console.error(
                "Reject appointment error:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء رفض الموعد"
            });
        }
    }
);


 // ============================================================
 // START APPOINTMENT
 // ============================================================

app.post(
    "/api/appointments/:bookingNumber/start",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const database = readDatabase();

            const appointment = database.appointments.find(
                item =>
                    String(item.bookingNumber) ===
                        String(req.params.bookingNumber) &&
                    Number(item.doctorId) ===
                        Number(req.doctor.id)
            );

            if (!appointment) {
                return res.status(404).json({
                    success: false,
                    message: "الموعد غير موجود"
                });
            }

            if (!["confirmed", "accepted"].includes(appointment.status)) {
                return res.status(400).json({
                    success: false,
                    message: "لا يمكن بدء هذا الموعد حاليا"
                });
            }

            // Prevent multiple started patients
            const alreadyStarted = database.appointments.find(
                item =>
                    Number(item.doctorId) ===
                        Number(req.doctor.id) &&
                    String(item.date) === String(appointment.date) &&
                    item.status === "started" &&
                    Number(item.id) !== Number(appointment.id)
            );

            if (alreadyStarted) {
                return res.status(409).json({
                    success: false,
                    message: "يوجد مريض قيد الفحص حاليا"
                });
            }

            appointment.status = "started";
            appointment.startedAt = new Date().toISOString();
            appointment.updatedAt = new Date().toISOString();

            const notification = {
                doctorId: null,
                appointmentId: appointment.id,
                patientPhone: appointment.patientPhone,
                bookingNumber: appointment.bookingNumber,
                type: "appointment_started",
                title: "حان دورك الآن 🩺",
                message: "حان دورك مع " + req.doctor.name + "."
            };

            createNotification(database, notification);

            const saveResult = await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ بدء الموعد"
                });
            }

            // Send Push to the patient's registered Android device
            try {
                await sendPatientPushNotification(
                    appointment,
                    notification
                );
            } catch (pushError) {
                console.error(
                    "Patient turn push failed:",
                    pushError.message
                );
            }

            const {
                patientPushKeyHash,
                patientFcmTokens,
                ...publicAppointment
            } = appointment;

            return res.json({
                success: true,
                message: "تم بدء الموعد",
                appointment: publicAppointment
            });

        } catch (error) {
            console.error(
                "Start appointment error:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء بدء الموعد"
            });
        }
    }
);

// ============================================================
// COMPLETE APPOINTMENT
// ============================================================


app.post(
    "/api/appointments/:bookingNumber/complete",
    checkDoctorAuth,
    (req, res) => {

        const database =
            readDatabase();

        const appointment =
            database.appointments.find(
                item =>
                    String(
                        item.bookingNumber
                    ) ===
                        String(
                            req.params.bookingNumber
                        ) &&
                    Number(
                        item.doctorId
                    ) ===
                        Number(
                            req.doctor.id
                        )
            );

        if (!appointment) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الموعد غير موجود"
                });
        }

        if (
            appointment.status !==
            "started"
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "لا يمكن إنهاء الموعد قبل بدء الفحص"
                });
        }

        appointment.status =
            "completed";

        appointment.completedAt =
            new Date().toISOString();

        appointment.updatedAt =
            new Date().toISOString();

        createNotification(
            database,
            {

                doctorId:
                    req.doctor.id,

                appointmentId:
                    appointment.id,

                patientPhone:
                    appointment.patientPhone,

                bookingNumber:
                    appointment.bookingNumber,

                type:
                    "appointment_completed",

                title:
                    "تم إنهاء الموعد",

                message:
    "تم إنهاء موعدك مع " +
    req.doctor.name +
    " بنجاح."

            }
        );

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم إنهاء الموعد",

            appointment

        });
    }
);

// ============================================================
// SUBMIT DOCTOR RATING
// ============================================================

app.post(
    "/api/appointments/:bookingNumber/rating",
    (req, res) => {

        const database =
            readDatabase();


        const appointment =
            database.appointments.find(
                item =>
                    String(
                        item.bookingNumber
                    ) ===
                    String(
                        req.params.bookingNumber
                    )
            );


        if(!appointment){

            return res
                .status(404)
                .json({
                    success:false,
                    message:
                        "الحجز غير موجود"
                });

        }


        // التقييم مسموح فقط بعد انتهاء الكشف

        if(
            appointment.status !==
            "completed"
        ){

            return res
                .status(400)
                .json({
                    success:false,
                    message:
                        "يمكن تقييم الطبيب بعد انتهاء الكشف فقط"
                });

        }


        const rating =
    Number(
        req.body.rating
    );

const review =
    String(
        req.body.review || ""
    ).trim();

const reviewerName =
    String(
        req.body.reviewerName || ""
    ).trim();


        // التحقق من التقييم

        if(
            !Number.isInteger(rating) ||
            rating < 1 ||
            rating > 5
        ){

            return res
                .status(400)
                .json({
                    success:false,
                    message:
                        "التقييم يجب أن يكون بين 1 و5 نجوم"
                });

        }


        // منع إرسال تقييم أكثر من مرة

        if(
            appointment.doctorRating
        ){

            return res
                .status(400)
                .json({
                    success:false,
                    message:
                        "تم إرسال تقييم هذا الموعد مسبقًا"
                });

        }


        appointment.doctorRating =
            rating;


        appointment.doctorRating =
    rating;

appointment.doctorReview =
    review;

appointment.reviewerName =
    reviewerName;

appointment.ratedAt =
    new Date().toISOString();

        appointment.updatedAt =
            new Date().toISOString();


        saveDatabase(
            database
        );


        res.json({
    success: true,
    message: "تم إرسال تقييمك بنجاح ❤️",
    rating,
    review,
    doctorId: appointment.doctorId
});

    }
);


// ============================================================
// DELETE ONE DOCTOR RATING — KEEP APPOINTMENT
// ============================================================

app.delete(
    "/api/doctor/ratings/:bookingNumber",
    checkDoctorAuth,
    async (req, res) => {

        try {

            const database = readDatabase();

            const doctorId = Number(req.doctor.id);

            const bookingNumber =
                String(req.params.bookingNumber || "").trim();

            if (!bookingNumber) {
                return res.status(400).json({
                    success: false,
                    message: "رقم الحجز غير صالح"
                });
            }

            const appointment =
                database.appointments.find(item =>
                    Number(item.doctorId) === doctorId &&
                    String(item.bookingNumber || item.booking || item.id || "").trim()
                        === bookingNumber
                );

            if (!appointment) {
                return res.status(404).json({
                    success: false,
                    message: "التقييم أو الموعد غير موجود"
                });
            }

            const rating = Number(appointment.doctorRating);

            if (
                !Number.isInteger(rating) ||
                rating < 1 ||
                rating > 5
            ) {
                return res.status(404).json({
                    success: false,
                    message: "هذا الموعد لا يحتوي على تقييم"
                });
            }

            // حذف بيانات التقييم فقط، دون حذف الموعد
            delete appointment.doctorRating;
            delete appointment.doctorReview;
            delete appointment.reviewerName;
            delete appointment.ratedAt;

            appointment.updatedAt = new Date().toISOString();

            await saveDatabase(database);

            return res.json({
                success: true,
                message: "تم حذف التقييم بنجاح"
            });

        } catch (error) {

            console.error(
                "DELETE DOCTOR RATING ERROR:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "تعذر حذف التقييم حاليًا"
            });

        }
    }
);


// ============================================================
// GET DOCTOR RATING
// ============================================================

app.get(
    "/api/doctors/:doctorId/rating",
    (req, res) => {

        const database =
            readDatabase();

        const doctorId =
            Number(
                req.params.doctorId
            );


        const ratings =
            database.appointments.filter(
                appointment =>
                    Number(
                        appointment.doctorId
                    ) === doctorId &&
                    appointment.status === "completed" &&
                    Number.isInteger(
                        Number(
                            appointment.doctorRating
                        )
                    ) &&
                    Number(
                        appointment.doctorRating
                    ) >= 1 &&
                    Number(
                        appointment.doctorRating
                    ) <= 5
            );


        const count =
            ratings.length;


        const total =
            ratings.reduce(
                (sum, appointment) =>
                    sum +
                    Number(
                        appointment.doctorRating
                    ),
                0
            );


        const average =
            count > 0
                ? Number(
                    (
                        total /
                        count
                    ).toFixed(1)
                )
                : 0;

        const reviews =
            ratings
                .filter(
                    appointment =>
                        String(
                            appointment.doctorReview || ""
                        ).trim()
                )
                .map(
    appointment => ({
        rating:
            Number(
                appointment.doctorRating
            ),

        review:
            String(
                appointment.doctorReview
            ).trim(),

        reviewerName:
            String(
                appointment.reviewerName ||
                appointment.patientName ||
                "مريض"
            ).trim(),

        ratedAt:
            appointment.ratedAt ||
            null
    })
)
                .reverse();
        
        res.json({

    success: true,

    doctorId,

    average,

    count,

    reviews

});

    }
);
// ============================================================
// DELETE OLD DOCTOR APPOINTMENTS
// ============================================================

app.delete(
    "/api/doctor/appointments/old",
    checkDoctorAuth,
    async (req, res) => {

        try {

            const database =
                readDatabase();

            const doctorId =
                Number(
                    req.doctor.id
                );

            // الوقت الحالي بتوقيت الجزائر
            const now =
                new Date();

            const today =
                new Intl.DateTimeFormat(
                    "en-CA",
                    {
                        timeZone:
                            "Africa/Algiers"
                    }
                ).format(now);

            const currentTime =
                new Intl.DateTimeFormat(
                    "en-GB",
                    {
                        timeZone:
                            "Africa/Algiers",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false
                    }
                ).format(now);

            const oldAppointments =
                database.appointments.filter(
                    appointment => {

                        // نتعامل فقط مع مواعيد هذا الطبيب
                        if (
                            Number(
                                appointment.doctorId
                            ) !== doctorId
                        ) {
                            return false;
                        }

                        // ------------------------------------------------
                        // الموعد الذي تم تقييمه لا نحذفه
                        // لأنه يحتوي على التقييم والتعليق
                        // ------------------------------------------------

                        if (
                            Number.isInteger(
                                Number(
                                    appointment.doctorRating
                                )
                            ) &&
                            Number(
                                appointment.doctorRating
                            ) >= 1 &&
                            Number(
                                appointment.doctorRating
                            ) <= 5
                        ) {
                            return false;
                        }

                        if (
                            !appointment.date ||
                            !appointment.time
                        ) {
                            return false;
                        }

                        const appointmentDate =
                            String(
                                appointment.date
                            ).trim();

                        const appointmentTime =
                            String(
                                appointment.time
                            ).trim();

                        // تاريخ أقدم من اليوم
                        if (
                            appointmentDate <
                            today
                        ) {
                            return true;
                        }

                        // تاريخ اليوم والساعة فاتت
                        if (
                            appointmentDate ===
                            today &&
                            appointmentTime <=
                            currentTime
                        ) {
                            return true;
                        }

                        return false;
                    }
                );

            const deletedCount =
                oldAppointments.length;

            // حذف المواعيد القديمة فقط
            // مع الحفاظ على المواعيد التي تحتوي على تقييم
            database.appointments =
                database.appointments.filter(
                    appointment => {

                        if (
                            Number(
                                appointment.doctorId
                            ) !== doctorId
                        ) {
                            return true;
                        }

                        // ------------------------------------------------
                        // الحفاظ على الموعد الذي تم تقييمه
                        // ------------------------------------------------

                        if (
                            Number.isInteger(
                                Number(
                                    appointment.doctorRating
                                )
                            ) &&
                            Number(
                                appointment.doctorRating
                            ) >= 1 &&
                            Number(
                                appointment.doctorRating
                            ) <= 5
                        ) {
                            return true;
                        }

                        if (
                            !appointment.date ||
                            !appointment.time
                        ) {
                            return true;
                        }

                        const appointmentDate =
                            String(
                                appointment.date
                            ).trim();

                        const appointmentTime =
                            String(
                                appointment.time
                            ).trim();

                        const isOld =
                            appointmentDate <
                            today ||
                            (
                                appointmentDate ===
                                today &&
                                appointmentTime <=
                                currentTime
                            );

                        return !isOld;
                    }
                );

            if (
                deletedCount > 0
            ) {

                await saveDatabase(
                    database
                );
            }

            res.json({

                success: true,

                message:
                    deletedCount > 0
                        ? `تم حذف ${deletedCount} موعد قديم`
                        : "لا توجد مواعيد قديمة للحذف",

                deletedCount,

                today,

                currentTime

            });

        } catch (error) {

            console.error(
                "خطأ في حذف المواعيد القديمة:",
                error
            );

            res.status(500).json({

                success: false,

                message:
                    "حدث خطأ أثناء حذف المواعيد القديمة"

            });

        }

    }
);
// ============================================================
// ADMIN LOGIN
// ============================================================

app.post(
    "/api/admin/login",
    (req, res) => {

        if (!ADMIN_KEY) {
            return res.status(503).json({
                success: false,
                message: "إعداد مفتاح الإدارة غير مكتمل على الخادم"
            });
        }

        const providedKey =
            req.body.key ||
            req.body.adminKey ||
            req.headers["x-admin-key"];

        if (
            !providedKey ||
            !safeStringEqual(providedKey, ADMIN_KEY)
        ) {

            return res
                .status(401)
                .json({
                    success: false,
                    message:
                        "مفتاح الإدارة غير صحيح"
                });
        }

        res.json({

            success: true,

            token:
                ADMIN_KEY,

            message:
                "تم تسجيل الدخول بنجاح"

        });
    }
);


/* ============================================================
   ADMIN FCM TOKEN REGISTRATION
============================================================ */

app.post(
    "/api/admin/fcm-token",
    checkAdminKey,
    async (req, res) => {
        try {
            const token =
                typeof req.body?.token === "string"
                    ? req.body.token.trim()
                    : "";

            if (!token || token.length > 4096) {
                return res.status(400).json({
                    success: false,
                    message: "رمز إشعارات الإدارة غير صالح"
                });
            }

            const database = readDatabase();

            if (!Array.isArray(database.adminFcmTokens)) {
                database.adminFcmTokens = [];
            }

            // منع تكرار رمز الجهاز نفسه.
            database.adminFcmTokens = [
                token,
                ...database.adminFcmTokens.filter(
                    item =>
                        typeof item === "string" &&
                        item !== token
                )
            ].slice(0, 5);

            const saveResult = await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ رمز إشعارات الإدارة"
                });
            }

            return res.json({
                success: true,
                message: "تم تسجيل جهاز إشعارات الإدارة"
            });

        } catch (error) {
            console.error(
                "Admin FCM token registration failed:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "تعذر تسجيل جهاز إشعارات الإدارة"
            });
        }
    }
);


/* ============================================================
   ADMIN NOTIFICATIONS API
============================================================ */

// Get admin notifications and unread count.
app.get(
    "/api/admin/notifications",
    checkAdminKey,
    (req, res) => {
        try {
            const database = readDatabase();

            const notifications =
                Array.isArray(database.adminNotifications)
                    ? database.adminNotifications
                    : [];

            const unreadCount = notifications.filter(
                notification => notification.read !== true
            ).length;

            return res.json({
                success: true,
                unreadCount,
                notifications: notifications.slice(0, 50)
            });
        } catch (error) {
            console.error(
                "Failed to load admin notifications:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "تعذر تحميل إشعارات الإدارة"
            });
        }
    }
);


// Mark one notification as read, or all if no ID is provided.
app.post(
    "/api/admin/notifications/read",
    checkAdminKey,
    async (req, res) => {
        try {
            const database = readDatabase();

            if (!Array.isArray(database.adminNotifications)) {
                database.adminNotifications = [];
            }

            const notificationId = req.body?.id;

            if (
                notificationId !== undefined &&
                notificationId !== null
            ) {
                const target = database.adminNotifications.find(
                    notification =>
                        String(notification.id) ===
                        String(notificationId)
                );

                if (target) {
                    target.read = true;
                }
            } else {
                database.adminNotifications.forEach(
                    notification => {
                        notification.read = true;
                    }
                );
            }

            const saveResult = await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ حالة الإشعارات"
                });
            }

            return res.json({
                success: true
            });
        } catch (error) {
            console.error(
                "Failed to update admin notifications:",
                error.message
            );

            return res.status(500).json({
                success: false,
                message: "تعذر تحديث إشعارات الإدارة"
            });
        }
    }
);


// ============================================================
// ADMIN - DOCTOR ADS MODERATION
// ============================================================

app.get("/api/admin/doctor-ads", checkAdminKey, (req, res) => {
    const database = readDatabase();
    const ads = database.doctorAds
        .map(ad => {
            const doctor = database.doctors.find(
                item => Number(item.id) === Number(ad.doctorId)
            );

            return {
                ...ad,
                doctorName: doctor?.name || "طبيب غير موجود",
                doctorSpecialty: doctor?.specialty || ""
            };
        })
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.json({ success: true, ads });
});

// ============================================================
// ADMIN - PATIENT-FACING ADMIN ANNOUNCEMENTS
// ============================================================
app.get("/api/admin/patient-ads", checkAdminKey, (req, res) => {
    const database = readDatabase();
    const ads = [...database.adminAds].sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    return res.json({ success: true, ads });
});

app.post("/api/admin/patient-ads", checkAdminKey, async (req, res) => {
    const title = String(req.body?.title || "").trim();
    const description = String(req.body?.description || "").trim();
    const icon = String(req.body?.icon || "📢");
    const theme = String(req.body?.theme || "navy");

    if (!title || !description) {
        return res.status(400).json({
            success: false,
            message: "عنوان الإعلان ونصه مطلوبان"
        });
    }
    if (title.length > 100 || description.length > 1000) {
        return res.status(400).json({
            success: false,
            message: "تجاوز الإعلان الحد المسموح للنص"
        });
    }
    if (!["📢", "📣", "🩺", "🏥", "📅", "🔔", "⭐", "❤️"].includes(icon)) {
        return res.status(400).json({
            success: false,
            message: "رمز الإعلان غير صالح"
        });
    }
    if (!["navy", "teal", "plum", "amber"].includes(theme)) {
        return res.status(400).json({
            success: false,
            message: "لون الإعلان غير صالح"
        });
    }

    const database = readDatabase();
    const now = new Date().toISOString();
    const ad = {
        id: crypto.randomBytes(12).toString("hex"),
        title,
        description,
        icon,
        theme,
        active: true,
        createdAt: now,
        updatedAt: now
    };
    database.adminAds.unshift(ad);

    const saveResult = await saveDatabase(database);
    if (saveResult === false) {
        return res.status(500).json({
            success: false,
            message: "تعذر حفظ إعلان الإدارة"
        });
    }
    return res.status(201).json({
        success: true,
        message: "تم نشر إعلان الإدارة",
        ad
    });
});

app.patch("/api/admin/patient-ads/:id", checkAdminKey, async (req, res) => {
    if (typeof req.body?.active !== "boolean") {
        return res.status(400).json({
            success: false,
            message: "حالة الإعلان غير صالحة"
        });
    }
    const database = readDatabase();
    const ad = database.adminAds.find(
        item => String(item.id) === String(req.params.id)
    );
    if (!ad) {
        return res.status(404).json({
            success: false,
            message: "الإعلان غير موجود"
        });
    }
    ad.active = req.body.active;
    ad.updatedAt = new Date().toISOString();
    const saveResult = await saveDatabase(database);
    if (saveResult === false) {
        return res.status(500).json({
            success: false,
            message: "تعذر تحديث حالة الإعلان"
        });
    }
    return res.json({
        success: true,
        message: ad.active ? "تم تفعيل الإعلان" : "تم إيقاف الإعلان",
        ad
    });
});

app.delete("/api/admin/patient-ads/:id", checkAdminKey, async (req, res) => {
    const database = readDatabase();
    const index = database.adminAds.findIndex(
        item => String(item.id) === String(req.params.id)
    );
    if (index < 0) {
        return res.status(404).json({
            success: false,
            message: "الإعلان غير موجود"
        });
    }
    database.adminAds.splice(index, 1);
    const saveResult = await saveDatabase(database);
    if (saveResult === false) {
        return res.status(500).json({
            success: false,
            message: "تعذر حذف الإعلان"
        });
    }
    return res.json({ success: true, message: "تم حذف الإعلان" });
});

app.patch("/api/admin/doctor-ads/:id", checkAdminKey, async (req, res) => {
    const status = String(req.body?.status || "");
    if (!["approved", "rejected"].includes(status)) {
        return res.status(400).json({
            success: false,
            message: "حالة المراجعة غير صحيحة"
        });
    }

    const database = readDatabase();
    const ad = database.doctorAds.find(
        item => String(item.id) === String(req.params.id)
    );

    if (!ad) {
        return res.status(404).json({
            success: false,
            message: "الإعلان غير موجود"
        });
    }

    ad.status = status;
    ad.updatedAt = new Date().toISOString();
    const saveResult = await saveDatabase(database);

    if (saveResult === false) {
        return res.status(500).json({
            success: false,
            message: "تعذر حفظ قرار مراجعة الإعلان"
        });
    }

    return res.json({
        success: true,
        message: status === "approved" ? "تمت الموافقة على الإعلان" : "تم رفض الإعلان",
        ad
    });
});

// ============================================================
// ADMIN STATS
// ============================================================

app.get(
    "/api/admin/stats",
    checkAdminKey,
    (req, res) => {

        const database =
            readDatabase();

        const appointments =
            database.appointments;

        const doctors =
            database.doctors;

        res.json({

            success: true,

            stats: {

                doctors:
                    doctors.length,

                activeDoctors:
                    doctors.filter(
                        doctor =>
                            doctor.active !== false
                    ).length,

                onlineDoctors:
                    doctors.filter(
                        doctor =>
                            doctor.online === true
                    ).length,

                appointments:
                    appointments.length,

                pending:
                    appointments.filter(
                        item =>
                            item.status ===
                            "pending"
                    ).length,

                confirmed:
                    appointments.filter(
                        item =>
                            [
                                "confirmed",
                                "accepted"
                            ].includes(
                                item.status
                            )
                    ).length,

                started:
                    appointments.filter(
                        item =>
                            item.status ===
                            "started"
                    ).length,

                completed:
                    appointments.filter(
                        item =>
                            item.status ===
                            "completed"
                    ).length,

                rejected:
                    appointments.filter(
                        item =>
                            item.status ===
                            "rejected"
                    ).length

            }

        });
    }
);

// ============================================================
// ADMIN APPOINTMENTS
// ============================================================

app.get(
    "/api/admin/appointments",
    checkAdminKey,
    (req, res) => {

        const database = readDatabase();

        const {
            status,
            doctorId,
            date,
            search
        } = req.query;

        const doctors =
            Array.isArray(database.doctors)
                ? database.doctors
                : [];

        const allAppointments =
    Array.isArray(database.appointments)
        ? [...database.appointments]
        : [];

let appointments =
    [...allAppointments];

        if (status) {
            appointments =
                appointments.filter(
                    appointment =>
                        appointment.status === status
                );
        }

        if (doctorId) {
            appointments =
                appointments.filter(
                    appointment =>
                        Number(appointment.doctorId) ===
                        Number(doctorId)
                );
        }

        if (date) {
            appointments =
                appointments.filter(
                    appointment =>
                        String(appointment.date) ===
                        String(date)
                );
        }

        if (search) {

            const query =
                String(search).toLowerCase().trim();

            appointments =
                appointments.filter(appointment => {

                    const doctor =
                        doctors.find(
                            item =>
                                Number(item.id) ===
                                Number(appointment.doctorId)
                        );

                    return (
                        String(appointment.patientName || "")
                            .toLowerCase().includes(query) ||

                        String(appointment.patientPhone || "")
                            .toLowerCase().includes(query) ||

                        String(appointment.bookingNumber || "")
                            .toLowerCase().includes(query) ||

                        String(
                            appointment.doctorName ||
                            (doctor && doctor.name) ||
                            ""
                        ).toLowerCase().includes(query)
                    );

                });
        }

        appointments.sort(
            (a, b) =>
                new Date(b.createdAt || 0) -
                new Date(a.createdAt || 0)
        );

        const orphanedCount =
    allAppointments.filter(appointment =>
        !doctors.some(doctor =>
            Number(doctor.id) ===
            Number(appointment.doctorId)
        )
    ).length;

        res.json({

    success: true,

    count: appointments.length,

    orphanedCount: orphanedCount,

            // جميع الأطباء المسجلين حالياً
            doctors: doctors.map(doctor => ({
                id: doctor.id,
                name: doctor.name || "طبيب بدون اسم",
                status: doctor.status || "approved",
                active: doctor.active !== false
            })),

            // الحجوزات فقط دون بيانات المريض الخاصة
            appointments: appointments.map(appointment => {

                const doctor =
                    doctors.find(
                        item =>
                            Number(item.id) ===
                            Number(appointment.doctorId)
                    );

                return {

                    id: appointment.id,

                    bookingNumber:
                        appointment.bookingNumber || "",

                    doctorId:
                        appointment.doctorId || "",

                    doctorName:
                        appointment.doctorName ||
                        (doctor && doctor.name) ||
                        "",

                    doctorStatus:
                        doctor
                            ? doctor.status || "approved"
                            : "deleted",

                    patientName:
                        appointment.patientName || "",

                    date:
                        appointment.date || "",

                    time:
                        appointment.time || "",

                    status:
                        appointment.status || "",

                    createdAt:
                        appointment.createdAt || ""

                };

            })

        });

    }
);
// ============================================================
// ADMIN — DELETE ALL APPOINTMENTS OF ONE DOCTOR
// ============================================================

app.delete(
    "/api/admin/doctors/:doctorId/appointments",
    checkAdminKey,
    async (req, res) => {

        try {

            const database = readDatabase();

            const doctorId =
                Number(req.params.doctorId);

            if (
                !Number.isSafeInteger(doctorId) ||
                doctorId <= 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "رقم الطبيب غير صالح."
                });
            }

            const doctors =
    Array.isArray(database.doctors)
        ? database.doctors
        : [];

const appointments =
    Array.isArray(database.appointments)
        ? database.appointments
        : [];

const doctor =
    doctors.find(
        item =>
            Number(item.id) === doctorId
    );

            if (!doctor) {
                return res.status(404).json({
                    success: false,
                    message: "الطبيب غير موجود."
                });
            }

            const remainingAppointments =
    appointments.filter(
        appointment =>
            Number(appointment.doctorId) !== doctorId
    );

const deletedCount =
    appointments.length -
    remainingAppointments.length;

            if (deletedCount === 0) {
                return res.json({
                    success: true,
                    deletedCount: 0,
                    message: "لا توجد حجوزات لحذفها."
                });
            }

            database.appointments =
    remainingAppointments;

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ عملية الحذف."
                });
            }

            return res.json({
                success: true,
                deletedCount,
                message:
                    `تم حذف ${deletedCount} حجزاً، مع الاحتفاظ بحساب الطبيب.`
            });

        } catch (error) {

            console.error(
                "ADMIN DELETE DOCTOR APPOINTMENTS ERROR:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء حذف الحجوزات."
            });

        }

    }
);

// ============================================================
// ADMIN — CLEAN ORPHANED APPOINTMENTS
// حذف حجوزات الأطباء الذين حذفت حساباتهم فقط
// ============================================================

app.delete(
    "/api/admin/appointments/orphaned",
    checkAdminKey,
    async (req, res) => {

        try {

            const database = readDatabase();

            const doctors =
                Array.isArray(database.doctors)
                    ? database.doctors
                    : [];

            const appointments =
                Array.isArray(database.appointments)
                    ? database.appointments
                    : [];

            // الاحتفاظ بحجوزات الأطباء الموجودين حالياً
            const remainingAppointments =
                appointments.filter(appointment => {

                    return doctors.some(doctor =>

                        Number(doctor.id) ===
                        Number(appointment.doctorId)

                    );

                });

            const deletedCount =
                appointments.length -
                remainingAppointments.length;

            if (deletedCount === 0) {

                return res.json({
                    success: true,
                    deletedCount: 0,
                    message: "لا توجد سجلات لأطباء محذوفين."
                });

            }

            database.appointments =
                remainingAppointments;

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {

                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ عملية التنظيف."
                });

            }

            return res.json({

                success: true,

                deletedCount,

                message:
                    `تم تنظيف ${deletedCount} سجل حجز تابع لأطباء محذوفين.`

            });

        } catch (error) {

            console.error(
                "ADMIN CLEAN ORPHANED APPOINTMENTS ERROR:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء تنظيف السجلات."
            });

        }

    }
);
// ============================================================
// ADMIN DOCTORS
// ============================================================

app.get(
    "/api/admin/doctors",
    checkAdminKey,
    async (req, res) => {

        const database =
            readDatabase();

        res.json({

            success: true,

            count:
                database.doctors.length,

            doctors:
                cleanDoctors(
                    database.doctors
                )
        });
    }
);
// ============================================================
// ADMIN - VERIFY DOCTOR PROFESSIONAL CREDENTIALS
// ============================================================

app.patch(
    "/api/admin/doctors/:id/verification",
    checkAdminKey,
    async (req, res) => {
        try {
            if (typeof req.body?.verified !== "boolean") {
                return res.status(400).json({
                    success: false,
                    message: "حالة التوثيق غير صالحة"
                });
            }

            const database = readDatabase();
            const doctor = database.doctors.find(
                item => Number(item.id) === Number(req.params.id)
            );

            if (!doctor) {
                return res.status(404).json({
                    success: false,
                    message: "الطبيب غير موجود"
                });
            }

            if (req.body.verified && (
                doctor.active === false ||
                !["active", "approved"].includes(String(doctor.status || "").toLowerCase())
            )) {
                return res.status(409).json({
                    success: false,
                    message: "لا يمكن توثيق طبيب غير معتمد أو غير نشط"
                });
            }

            doctor.verified = req.body.verified;
            if (req.body.verified) {
                doctor.verifiedAt = new Date().toISOString();
            } else {
                delete doctor.verifiedAt;
            }

            await saveDatabase(database);
            return res.json({
                success: true,
                doctor: cleanDoctor(doctor),
                message: req.body.verified
                    ? "تم توثيق الطبيب بنجاح"
                    : "تم إلغاء توثيق الطبيب"
            });
        } catch (error) {
            console.error("Admin doctor verification:", error);
            return res.status(500).json({
                success: false,
                message: "تعذر تحديث حالة التوثيق"
            });
        }
    }
);

/* ============================================================
   DOCTOR SUPPORT MESSAGES
============================================================ */

// Doctor: get own support messages
app.get(
    "/api/doctor/support-messages",
    checkDoctorAuth,
    (req, res) => {
        const database = readDatabase();

        const doctorId = Number(req.doctor.id);

        const messages = (
            database.supportMessages || []
        ).filter(
            item => Number(item.doctorId) === doctorId
        );

        res.json({
            success: true,
            messages
        });
    }
);


// Doctor: send a support message
app.post(
    "/api/doctor/support-messages",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const message = String(
                req.body?.message || ""
            ).trim();

            if (!message) {
                return res.status(400).json({
                    success: false,
                    message: "اكتب الرسالة أولاً"
                });
            }

            if (message.length > 3000) {
                return res.status(400).json({
                    success: false,
                    message: "الرسالة طويلة جدًا"
                });
            }

            const database = readDatabase();

            if (!Array.isArray(database.supportMessages)) {
                database.supportMessages = [];
            }

            const entry = {
                id: Date.now().toString() + "-" +
                    Math.random().toString(36).slice(2, 8),
                doctorId: Number(req.doctor.id),
                sender: "doctor",
                message,
                createdAt: new Date().toISOString()
            };

            database.supportMessages.push(entry);

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ الرسالة. حاول مرة أخرى."
                });
            }

            // Notify admin when a doctor sends a support message
try {
    await sendAdminPushNotification({
        type: "support_message",
        title: "رسالة دعم جديدة من طبيب",
        message: message,
        doctorId: Number(req.doctor.id)
    });
} catch (pushError) {
    console.error(
        "Admin support push failed:",
        pushError.message
    );
}

            return res.json({
                success: true,
                message: "تم إرسال رسالتك",
                item: entry
            });

        } catch (error) {
            console.error("Doctor support message error:", error);

            return res.status(500).json({
                success: false,
                message: "تعذر إرسال الرسالة"
            });
        }
    }
);


/* ============================================================
   DOCTOR: DELETE ENTIRE SUPPORT CONVERSATION
============================================================ */

app.delete(
    "/api/doctor/support-messages",
    checkDoctorAuth,
    async (req, res) => {
        try {
            const database = readDatabase();

            if (!Array.isArray(database.supportMessages)) {
                database.supportMessages = [];
            }

            const doctorId = Number(req.doctor.id);

            const previousCount =
                database.supportMessages.length;

            database.supportMessages =
                database.supportMessages.filter(
                    item => Number(item.doctorId) !== doctorId
                );

            const deletedCount =
                previousCount -
                database.supportMessages.length;

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حذف المحادثة. حاول مرة أخرى."
                });
            }

            return res.json({
                success: true,
                deletedCount,
                message: "تم حذف المحادثة بنجاح"
            });

        } catch (error) {
            console.error(
                "Doctor support conversation deletion error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "حدث خطأ أثناء حذف المحادثة"
            });
        }
    }
);
 // Admin: get all support messages, or one doctor's conversation
app.get(
    "/api/admin/support-messages",
    checkAdminKey,
    (req, res) => {
        try {
            const database = readDatabase();

            const allMessages = Array.isArray(database.supportMessages)
                ? database.supportMessages
                : [];

            const rawDoctorId = req.query.doctorId;
            let filtered = allMessages;

            if (rawDoctorId !== undefined) {
                const doctorId = Number(rawDoctorId);

                if (
                    !Number.isSafeInteger(doctorId) ||
                    doctorId <= 0
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "معرّف الطبيب غير صحيح",
                        messages: []
                    });
                }

                filtered = allMessages.filter(
                    item => Number(item.doctorId) === doctorId
                );
            }

            // ترتيب الرسائل من الأقدم إلى الأحدث
            const messages = [...filtered].sort((a, b) => {
                const timeA = Date.parse(a.createdAt || "");
                const timeB = Date.parse(b.createdAt || "");

                const safeA = Number.isNaN(timeA) ? 0 : timeA;
                const safeB = Number.isNaN(timeB) ? 0 : timeB;

                return safeA - safeB;
            });

            return res.json({
                success: true,
                messages
            });

        } catch (error) {
            console.error("Admin support inbox error:", error);

            return res.status(500).json({
                success: false,
                message: "تعذر تحميل رسائل الأطباء",
                messages: []
            });
        }
    }
);


// Admin: reply to a doctor
app.post(
    "/api/admin/support-messages",
    checkAdminKey,
    async (req, res) => {
        try {
            const doctorId = Number(req.body?.doctorId);
            const message = String(
                req.body?.message || ""
            ).trim();

            if (
                !Number.isSafeInteger(doctorId) ||
                doctorId <= 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "معرّف الطبيب غير صحيح"
                });
            }

            if (!message) {
                return res.status(400).json({
                    success: false,
                    message: "اكتب الرد أولاً"
                });
            }

            if (message.length > 3000) {
                return res.status(400).json({
                    success: false,
                    message: "الرد طويل جدًا"
                });
            }

            const database = readDatabase();

            const doctorExists = database.doctors.some(
                doctor => Number(doctor.id) === doctorId
            );

            if (!doctorExists) {
                return res.status(404).json({
                    success: false,
                    message: "الطبيب غير موجود"
                });
            }

            if (!Array.isArray(database.supportMessages)) {
                database.supportMessages = [];
            }

            const entry = {
                id: Date.now().toString() + "-" +
                    Math.random().toString(36).slice(2, 8),
                doctorId,
                sender: "admin",
                message,
                createdAt: new Date().toISOString()
            };

            database.supportMessages.push(entry);

            const saveResult =
                await saveDatabase(database);

            if (saveResult === false) {
                return res.status(500).json({
                    success: false,
                    message: "تعذر حفظ الرد. حاول مرة أخرى."
                });
            }

            // Notify doctor when admin replies to support
try {
    const targetDoctor = database.doctors.find(
        doctor => Number(doctor.id) === doctorId
    );

    if (targetDoctor) {
        await sendDoctorPushNotification(targetDoctor, {
            type: "support_message",
            title: "رد جديد من إدارة طبيبك",
            message: message
        });
    }
} catch (pushError) {
    console.error(
        "Doctor support push failed:",
        pushError.message
    );
}

            return res.json({
                success: true,
                message: "تم إرسال الرد",
                item: entry
            });

        } catch (error) {
            console.error("Admin support reply error:", error);

            return res.status(500).json({
                success: false,
                message: "تعذر إرسال الرد"
            });
        }
    }
);


// ============================================================
// ADMIN ADD DOCTOR
// ============================================================

app.post(
    "/api/admin/doctors",
    checkAdminKey,
    async (req, res) => {

        const {
    name,
    specialty,
    wilaya,
    municipality,
    phone,
    whatsapp,
    duration,
    password,
    loginPassword,
    gender
} = req.body;

        if (
            !name ||
            !specialty ||
            !wilaya ||
            !municipality ||
            !phone ||
            !String(password || loginPassword || "").trim()
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "الاسم والتخصص والولاية والبلدية والهاتف وكلمة مرور من 8 أحرف على الأقل مطلوبة"
                });
        }

        const database =
            readDatabase();

        const normalizedPhone =
            normalizePhone(
                phone
            );

        const normalizedWhatsapp =
            normalizePhone(
                whatsapp ||
                phone
            );

        const duplicate =
            database.doctors.find(
                doctor => {

                    const existingPhone =
                        normalizePhone(
                            doctor.phone
                        );

                    const existingWhatsapp =
                        normalizePhone(
                            doctor.whatsapp
                        );

                    return (
                        existingPhone ===
                            normalizedPhone ||

                        existingWhatsapp ===
                            normalizedPhone ||

                        existingPhone ===
                            normalizedWhatsapp ||

                        existingWhatsapp ===
                            normalizedWhatsapp
                    );
                }
            );

        if (duplicate) {

            return res
                .status(409)
                .json({
                    success: false,
                    message:
                        "رقم الهاتف موجود مسبقا"
                });
        }

        const submittedPassword = String(password || loginPassword).trim();
        if (submittedPassword.length < 8) {
            return res.status(400).json({
                success: false,
                message: "كلمة المرور يجب أن تتكون من 8 أحرف على الأقل"
            });
        }
        const hashedPassword = await hashDoctorPassword(submittedPassword);

        const doctor = {

            id:
                generateId(
                    database.doctors
                ),

            name:
                String(name).trim(),
            gender:
    String(
        gender || "male"
    ).trim(),

            specialty:
                String(
                    specialty
                ).trim(),

            wilaya:
                String(
                    wilaya
                ).trim(),

            municipality:
                String(
                    municipality
                ).trim(),

            phone:
                normalizedPhone,

            whatsapp:
                normalizedWhatsapp,

            duration:
                Number(duration) ||
                15,

            active: true,

            online: false,

            loginPassword:
                hashedPassword,

            workingHours: {

                enabled: true,

                days: [
                    0,
                    1,
                    2,
                    3,
                    4
                ],

                open: "08:00",

                close: "17:00"

            },

            vacation: {

                enabled: false,

                startDate: "",

                endDate: ""

            },

            createdAt:
                new Date().toISOString()

        };

        database.doctors.push(
            doctor
        );

        saveDatabase(
            database
        );

        res
            .status(201)
            .json({

                success: true,

                message:
                    "تمت إضافة الطبيب بنجاح",

                doctor:
                    cleanDoctor(
                        doctor
                    )

            });
    }
);
// ============================================================
// ADMIN APPROVE DOCTOR
// ============================================================

app.post(
    "/api/admin/doctors/:id/approve",
checkAdminKey,
async (req, res) => {

        try {

            const database =
                readDatabase();

            const doctor =
                database.doctors.find(
                    item =>
                        Number(item.id) ===
                        Number(req.params.id)
                );


            if (!doctor) {

                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "الطبيب غير موجود"
                    });

            }

const shouldNotifyDoctor =
    doctor.status === "pending";
            doctor.status =
                "approved";

            doctor.active =
                true;

           doctor.online =
    false;

// إلغاء الجلسات القديمة قبل تفعيل الحساب
for (const [token, session] of doctorSessions) {
    if (
        Number(session.doctorId) ===
        Number(doctor.id)
    ) {
        doctorSessions.delete(token);
    }
}

doctor.approvedAt =
    new Date().toISOString();

            const saveResult = await saveDatabase(database);

if (saveResult === false) {
    return res.status(500).json({
        success: false,
        message: "تعذر حفظ الموافقة، يرجى المحاولة مرة أخرى"
    });
}

if (shouldNotifyDoctor) {

    const approvalNotification = createNotification(database, {
        doctorId: Number(doctor.id),
        type: "doctor_approved",
        title: "🎉 تم تأكيد تسجيلك في طبيبك",
        message: "تمت الموافقة على حسابك بنجاح، ويمكنك الدخول الآن إلى تطبيق طبيبك والبدء في استعمال خدماته."
    });

    try {
    const notificationSaveResult =
        await saveDatabase(database);

    if (notificationSaveResult === false) {
        console.error(
            "تعذر حفظ إشعار الموافقة للطبيب"
        );
    } else {
        await sendDoctorPushNotification(
            doctor,
            approvalNotification
        );
    }

} catch (pushError) {
        console.error(
            "خطأ في إرسال إشعار الموافقة للطبيب:",
            pushError
        );
    }

}
            res.json({

                success: true,

                message:
                    "تمت الموافقة على الطبيب بنجاح",

                doctor:
                    cleanDoctor(
                        doctor
                    )

            });


        } catch (error) {

            console.error(
                "خطأ في قبول الطبيب:",
                error
            );


            res
                .status(500)
                .json({

                    success: false,

                    message:
                        "حدث خطأ أثناء قبول الطبيب"

                });

        }

    }
);


// ============================================================
// ADMIN REJECT DOCTOR
// ============================================================

app.post(
    "/api/admin/doctors/:id/reject",
    checkAdminKey,
async (req, res) => {

        try {

            const database =
                readDatabase();

            const doctor =
                database.doctors.find(
                    item =>
                        Number(item.id) ===
                        Number(req.params.id)
                );


            if (!doctor) {

                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "الطبيب غير موجود"
                    });

            }

            doctor.status =
"rejected";

doctor.active =
false;

doctor.online =
false;

// إلغاء جميع جلسات الطبيب عند رفضه
for (const [token, session] of doctorSessions) {
if (
Number(session.doctorId) ===
Number(doctor.id)
) {
doctorSessions.delete(token);
}
}

            doctor.rejectedAt =
                new Date().toISOString();


            const saveResult = await saveDatabase(database);

if (saveResult === false) {
    return res.status(500).json({
        success: false,
        message: "تعذر حفظ رفض الطلب، يرجى المحاولة مرة أخرى"
    });
}
            res.json({

                success: true,

                message:
                    "تم رفض طلب الطبيب",

                doctor:
                    cleanDoctor(
                        doctor
                    )

            });


        } catch (error) {

            console.error(
                "خطأ في رفض الطبيب:",
                error
            );


            res
                .status(500)
                .json({

                    success: false,

                    message:
                        "حدث خطأ أثناء رفض الطبيب"

                });

        }

    }
);

// ============================================================
// ADMIN PENDING DOCTORS
// ============================================================

app.get(
    "/api/admin/doctors/pending",
    checkAdminKey,
    (req, res) => {
        try {
            const database = readDatabase();

            const pendingDoctors =
                database.doctors
                    .filter(
                        doctor =>
                            doctor.status === "pending"
                    )
                    .map(cleanDoctor);

            res.json({
                success: true,
                doctors: pendingDoctors,
                count: pendingDoctors.length
            });

        } catch (error) {

            console.error(
                "خطأ في جلب طلبات الأطباء المعلقة:",
                error
            );

            res.status(500).json({
                success: false,
                message:
                    "حدث خطأ أثناء جلب طلبات الأطباء"
            });
        }
    }
);
// ============================================================
// ADMIN UPDATE DOCTOR
// ============================================================

app.put(
    "/api/admin/doctors/:id",
    checkAdminKey,
    async (req, res) => {

        const database =
            readDatabase();

        const doctor =
            database.doctors.find(
                item =>
                    Number(item.id) ===
                    Number(req.params.id)
            );

        if (!doctor) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الطبيب غير موجود"
                });
        }

        const body =
            req.body;

        // ----------------------------------------------------
        // Check duplicate phone when changing
        // ----------------------------------------------------

        if (
            body.phone !== undefined
        ) {

            const newPhone =
                normalizePhone(
                    body.phone
                );

            const duplicate =
                database.doctors.find(
                    item =>
                        Number(item.id) !==
                            Number(
                                doctor.id
                            ) &&
                        normalizePhone(
                            item.phone
                        ) === newPhone
                );

            if (duplicate) {

                return res
                    .status(409)
                    .json({
                        success: false,
                        message:
                            "رقم الهاتف موجود عند طبيب آخر"
                    });
            }

            doctor.phone =
                newPhone;
        }

        if (
            body.whatsapp !== undefined
        ) {

            doctor.whatsapp =
                normalizePhone(
                    body.whatsapp
                );
        }

        if (
            body.name !== undefined
        ) {
            doctor.name =
                String(
                    body.name
                ).trim();
        }

        if (
    body.gender !== undefined
) {
    doctor.gender =
        String(
            body.gender
        ).trim();
}

        if (
            body.specialty !== undefined
        ) {
            doctor.specialty =
                String(
                    body.specialty
                ).trim();
        }

        if (
            body.wilaya !== undefined
        ) {
            doctor.wilaya =
                String(
                    body.wilaya
                ).trim();
        }

        if (
            body.municipality !== undefined
        ) {
            doctor.municipality =
                String(
                    body.municipality
                ).trim();
        }

        if (
            body.duration !== undefined
        ) {

            const duration =
                Number(
                    body.duration
                );

            if (
                Number.isFinite(
                    duration
                ) &&
                duration > 0
            ) {

                doctor.duration =
                    duration;
            }
        }

        if (
            body.active !== undefined
        ) {

            doctor.active =
                body.active === true;

            if (
                doctor.active === false
            ) {

                doctor.online =
                    false;

                // Remove active sessions
                for (
                    const [
                        token,
                        session
                    ]
                    of doctorSessions
                ) {

                    if (
                        Number(
                            session.doctorId
                        ) ===
                        Number(
                            doctor.id
                        )
                    ) {

                        doctorSessions.delete(
                            token
                        );
                    }
                }
            }
        }

        // Keep the saved status consistent with the admin form.
        if (body.status !== undefined) {
            const requestedStatus =
                String(body.status).trim().toLowerCase();

            const allowedStatuses = [
                "active",
                "approved",
                "inactive",
                "pending",
                "rejected"
            ];

            if (!allowedStatuses.includes(requestedStatus)) {
                return res.status(400).json({
                    success: false,
                    message: "حالة الطبيب غير صالحة"
                });
            }

            doctor.status =
                requestedStatus === "active"
                    ? "approved"
                    : requestedStatus;

            if (doctor.status !== "approved") {
                doctor.active = false;
                doctor.online = false;

                // Revoke any existing sessions for a non-approved doctor.
                for (const [token, session] of doctorSessions) {
                    if (Number(session.doctorId) === Number(doctor.id)) {
                        doctorSessions.delete(token);
                    }
                }
            } else if (body.active === undefined) {
                doctor.active = true;
            }
        } else if (body.active !== undefined) {
            doctor.status = doctor.active ? "approved" : "inactive";
        }

        if (body.password || body.loginPassword) {
            const newPassword = String(body.password || body.loginPassword);
            if (newPassword.length < 8) {
                return res.status(400).json({
                    success: false,
                    message: "كلمة المرور يجب أن تتكون من 8 أحرف على الأقل"
                });
            }
            doctor.loginPassword = await hashDoctorPassword(newPassword);
            delete doctor.password;

            // Invalidate existing sessions when an administrator resets a password.
            doctor.online = false;
            for (const [token, session] of doctorSessions) {
                if (Number(session.doctorId) === Number(doctor.id)) {
                    doctorSessions.delete(token);
                }
            }
        }

        if (
            body.workingHours &&
            typeof body.workingHours ===
                "object"
        ) {

            doctor.workingHours =
                body.workingHours;
        }

        if (
            body.vacation &&
            typeof body.vacation ===
                "object"
        ) {

            doctor.vacation =
                body.vacation;
        }

        doctor.updatedAt =
            new Date().toISOString();

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم تحديث بيانات الطبيب",

            doctor:
                cleanDoctor(
                    doctor
                )

        });
    }
);

// ============================================================
// ADMIN DELETE DOCTOR
// ============================================================

app.delete(
    "/api/admin/doctors/:id",
    checkAdminKey,
    async (req, res) => {

        const database =
            readDatabase();

        const doctorIndex =
            database.doctors.findIndex(
                doctor =>
                    Number(
                        doctor.id
                    ) ===
                    Number(
                        req.params.id
                    )
            );

        if (
            doctorIndex === -1
        ) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الطبيب غير موجود"
                });
        }

        const doctor =
            database.doctors[
                doctorIndex
            ];

        // ----------------------------------------------------
        // Delete doctor sessions
        // ----------------------------------------------------

        for (
            const [
                token,
                session
            ]
            of doctorSessions
        ) {

            if (
                Number(
                    session.doctorId
                ) ===
                Number(
                    doctor.id
                )
            ) {

                doctorSessions.delete(
                    token
                );
            }
        }

        // ----------------------------------------------------
        // Keep appointments history
        // ----------------------------------------------------

        database.doctors.splice(
            doctorIndex,
            1
        );

        const saveResult =
    await saveDatabase(database);

if (saveResult === false) {

    return res.status(500).json({
        success: false,
        message: "تعذر حفظ عملية حذف الطبيب."
    });

}

return res.json({

            success: true,

            message:
                "تم حذف الطبيب مع الحفاظ على سجل المواعيد"

        });
    }
);

/* ============================================================
   ADMIN APPOINTMENT HISTORY
============================================================ */

async function loadAdminAppointments(){

    const container =
        document.getElementById("adminAppointmentsTable");

    const count =
        document.getElementById("adminAppointmentsCount");

    const search =
        document.getElementById("adminAppointmentSearch").value.trim();

    const status =
        document.getElementById("adminAppointmentStatus").value;

    const date =
        document.getElementById("adminAppointmentDate").value;

    container.innerHTML =
        '<p style="text-align:center;padding:25px;color:#7027a0;">جاري تحميل السجلات...</p>';

    count.textContent = "";

    try{

        const params = new URLSearchParams();

        if(search) params.set("search", search);
        if(status) params.set("status", status);
        if(date) params.set("date", date);

        const data = await adminFetch(
            "/api/admin/appointments?" + params.toString()
        );

        const appointments =
            Array.isArray(data.appointments)
                ? data.appointments
                : [];

        const doctors =
            Array.isArray(data.doctors)
                ? data.doctors
                : [];

        count.textContent =
            "إجمالي الحجوزات: " + appointments.length +
            " · عدد الأطباء: " + doctors.length;

        const groups = new Map();

        doctors.forEach(doctor => {

            groups.set(String(doctor.id), {
                id: doctor.id,
                name: doctor.name || "طبيب بدون اسم",
                status: doctor.status || "approved",
                appointments: []
            });

        });

        appointments.forEach(appointment => {

            const key = String(appointment.doctorId || "");

            if(!groups.has(key)){

                groups.set(key, {
                    id: appointment.doctorId,
                    name: appointment.doctorName || "طبيب غير معروف",
                    status: appointment.doctorStatus || "deleted",
                    appointments: []
                });

            }

            groups.get(key).appointments.push(appointment);

        });

        const doctorStatusLabels = {
            active: "نشط",
            approved: "مقبول",
            pending: "قيد المراجعة",
            rejected: "مرفوض",
            inactive: "غير نشط",
            deleted: "غير موجود حالياً"
        };

        const statusColors = {
            approved: "#23845b",
            active: "#23845b",
            pending: "#b78322",
            rejected: "#bd4545",
            inactive: "#77717e",
            deleted: "#77717e"
        };

        let html = "";

        groups.forEach(doctor => {

            const doctorAppointments =
                doctor.appointments;

            html += `
                <div style="
                    margin-bottom:22px;
                    background:#f1eff3;
                    border:1px solid #e2d9e9;
                    border-radius:16px;
                    overflow:hidden;
                    box-shadow:0 3px 12px rgba(50,30,65,.05);
                ">

                    <div style="
                        padding:17px;
                        background:linear-gradient(110deg,#f5eff9,#eee9f2);
                        border-bottom:2px solid #c99732;
                        display:flex;
                        justify-content:space-between;
                        align-items:center;
                        flex-wrap:wrap;
                        gap:12px;
                    ">

                        <div>
                            <strong style="
                                color:#54216d;
                                font-size:16px;
                            ">
                                <i class="fa-solid fa-user-doctor"></i>
                                ${escapeHtml(doctor.name)}
                            </strong>

                            <div style="
                                margin-top:7px;
                                font-size:12px;
                                color:${statusColors[doctor.status] || "#777"};
                            ">
                                ${escapeHtml(
                                    doctorStatusLabels[doctor.status] ||
                                    doctor.status
                                )}
                                · ${doctorAppointments.length} حجز
                            </div>
                        </div>

                        <button
                            type="button"
                            disabled
                            title="سيتم تفعيل الحذف بعد تجهيز المسار الآمن"
                            style="
                                border:1px solid #d9b6b6;
                                background:#f7eeee;
                                color:#a34b4b;
                                padding:10px 14px;
                                border-radius:9px;
                                font-weight:600;
                                opacity:.65;
                                cursor:not-allowed;
                            "
                        >
                            <i class="fa-solid fa-trash"></i>
                            حذف سجلات الحجوزات
                        </button>

                    </div>

                    ${
                        doctorAppointments.length
                        ? `
                            <div style="overflow-x:auto;">

                                <table style="
                                    width:100%;
                                    min-width:580px;
                                    border-collapse:collapse;
                                    text-align:right;
                                    color:#403748;
                                ">

                                    <thead>
                                        <tr style="
                                            background:#e8e2ec;
                                            color:#54216d;
                                        ">
                                            <th style="padding:14px;">المريض</th>
                                            <th style="padding:14px;">التاريخ</th>
                                            <th style="padding:14px;">الساعة</th>
                                            <th style="padding:14px;">الحالة</th>
                                        </tr>
                                    </thead>

                                    <tbody>

                                        ${doctorAppointments.map(appointment => `

                                            <tr style="
                                                border-top:1px solid #e5dfe9;
                                                background:#f8f7f9;
                                            ">

                                                <td style="padding:13px;">
                                                    ${escapeHtml(appointment.patientName || "-")}
                                                </td>

                                                <td style="padding:13px;">
                                                    ${escapeHtml(appointment.date || "-")}
                                                </td>

                                                <td style="padding:13px;">
                                                    ${escapeHtml(appointment.time || "-")}
                                                </td>

                                                <td style="padding:13px;">
                                                    ${statusBadge(appointment.status)}
                                                </td>

                                            </tr>

                                        `).join("")}

                                    </tbody>

                                </table>

                            </div>
                        `
                        : `
                            <div style="
                                padding:24px;
                                text-align:center;
                                color:#817889;
                                font-size:13px;
                            ">
                                <i class="fa-regular fa-calendar-xmark"></i>
                                لا توجد حجوزات لهذا الطبيب حالياً.
                            </div>
                        `
                    }

                </div>
            `;

        });

        container.innerHTML = html ||
            '<div class="empty-state">لا يوجد أطباء مسجلون حالياً.</div>';

    }catch(error){

        container.innerHTML = `
            <div class="empty-state">
                ${escapeHtml(
                    error.message || "تعذر تحميل الحجوزات."
                )}
            </div>
        `;

    }

}
// ============================================================
// ADMIN REJECT APPOINTMENT
// ============================================================

app.post(
    "/api/admin/appointments/:bookingNumber/reject",
    checkAdminKey,
    (req, res) => {

        const database =
            readDatabase();

        const appointment =
            database.appointments.find(
                item =>
                    String(
                        item.bookingNumber
                    ) ===
                    String(
                        req.params.bookingNumber
                    )
            );

        if (!appointment) {

            return res
                .status(404)
                .json({
                    success: false,
                    message:
                        "الموعد غير موجود"
                });
        }

        const allowedStatuses = [

            "pending",
            "confirmed",
            "accepted"

        ];

        if (
            !allowedStatuses.includes(
                appointment.status
            )
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "لا يمكن رفض الموعد في حالته الحالية"
                });
        }

        const reason =
            req.body.reason ||
            "تم رفض الموعد من الإدارة";

        appointment.status =
            "rejected";

        appointment.rejectionReason =
            reason;

        appointment.rejectedAt =
            new Date().toISOString();

        appointment.updatedAt =
            new Date().toISOString();

        createNotification(
            database,
            {

                doctorId:
                    appointment.doctorId,

                appointmentId:
                    appointment.id,

                patientPhone:
                    appointment.patientPhone,

                bookingNumber:
                    appointment.bookingNumber,

                type:
                    "appointment_rejected",

                title:
                    "تم رفض الموعد",

                message:
                    `تم رفض موعدك. السبب: ${reason}`

            }
        );

        saveDatabase(
            database
        );

        res.json({

            success: true,

            message:
                "تم رفض الموعد",

            appointment

        });
    }
);

// ============================================================
// ADMIN NOTIFICATIONS - GET
// ============================================================

app.get(
    "/api/admin/notifications",
    checkAdminKey,
    (req, res) => {

        const database =
            readDatabase();

        const notifications =
            [...database.notifications]
                .sort(
                    (a, b) =>
                        new Date(
                            b.createdAt
                        ) -
                        new Date(
                            a.createdAt
                        )
                )
                .slice(
                    0,
                    200
                );

        res.json({

            success: true,

            notifications

        });
    }
);

// ============================================================
// ADMIN NOTIFICATION - CREATE
// ============================================================

app.post(
    "/api/admin/notifications",
        checkAdminKey,
    async (req, res) => {

        const {

            doctorId,
            patientPhone,
            bookingNumber,
            type,
            title,
            message

        } = req.body;

        if (
            !title ||
            !message
        ) {

            return res
                .status(400)
                .json({
                    success: false,
                    message:
                        "العنوان والرسالة مطلوبان"
                });
        }

        const database =
            readDatabase();

        const notification =
            createNotification(
                database,
                {

                    doctorId:
                        doctorId === undefined ||
                        doctorId === null ||
                        doctorId === ""
                            ? null
                            : Number(
                                doctorId
                            ),

                    patientPhone:
                        patientPhone || "",

                    bookingNumber:
                        bookingNumber || "",

                    type:
                        type || "admin",

                    title,

                    message

                }
            );

               const saveResult = await saveDatabase(database);

        if (saveResult === false) {
            return res.status(500).json({
                success: false,
                message: "تعذر حفظ الإشعار"
            });
        }

        // Send audible push notification to the target doctor.
        if (
            notification.doctorId !== null &&
            ["admin", "admin_announcement"].includes(notification.type)
        ) {
            const doctor = Array.isArray(database.doctors)
                ? database.doctors.find(
                    item =>
                        Number(item.id) ===
                        Number(notification.doctorId)
                )
                : null;

            if (doctor) {
                await sendDoctorPushNotification(
                    doctor,
                    notification
                );
            }
        }

        res
            .status(201)
            .json({

                success: true,

                message:
                    "تم إنشاء الإشعار",

                notification

            });
    }
);

// ============================================================
// HEALTH CHECK
// ============================================================

app.get(
    "/api/health",
    (req, res) => {

        const database =
            readDatabase();

        res.json({

            success: true,

            app:
                "TABIBK",

            message:
                "سيرفر طبيبك يعمل بنجاح 🩺",

            version:
                "1.0.0",

            status:
                databaseReady
                    ? "online"
                    : "starting",

            database:
                pgPool
                    ? "postgresql"
                    : "not-configured",

            doctors:
                database.doctors.length,

            appointments:
                database.appointments.length,

            time:
                new Date().toISOString()

        });
    }
);

// ============================================================
// PATIENT REMINDERS
// ============================================================


let patientRemindersProcessing = false;

async function processPatientReminders() {
    if (patientRemindersProcessing) {
        return;
    }

    patientRemindersProcessing = true;

    try {
        const database = readDatabase();
        const now = Date.now();
        let changed = false;

        const appointments = (
            Array.isArray(database.appointments)
                ? database.appointments
                : []
        ).filter(appointment =>
            ["confirmed", "accepted"].includes(
                appointment.status
            )
        );

        for (const appointment of appointments) {
            if (!appointment.date || !appointment.time) {
                continue;
            }

            const appointmentTime = new Date(
                `${appointment.date}T${appointment.time}:00+01:00`
            ).getTime();

            if (Number.isNaN(appointmentTime)) {
                continue;
            }

            const minutesLeft =
                (appointmentTime - now) / (60 * 1000);

            const reminders = [];

            if (
                minutesLeft <= 1440 &&
                minutesLeft > 60 &&
                !appointment.reminder24hSent
            ) {
                reminders.push({
                    flag: "reminder24hSent",
                    type: "reminder_24h",
                    title: "تذكير بموعدك 📅",
                    message:
                        `تذكير: لديك موعد مع ${appointment.doctorName} غدا بتاريخ ${appointment.date} على الساعة ${appointment.time}.`
                });
            }

            if (
                minutesLeft <= 60 &&
                minutesLeft > 0 &&
                !appointment.reminder1hSent
            ) {
                reminders.push({
                    flag: "reminder1hSent",
                    type: "reminder_1h",
                    title: "موعدك بعد قليل ⏰",
                    message:
                        `تذكير: موعدك مع ${appointment.doctorName} بعد أقل من ساعة، على الساعة ${appointment.time}.`
                });
            }

            for (const item of reminders) {
                const notificationData = {
                    appointmentId: appointment.id,
                    patientPhone: appointment.patientPhone,
                    bookingNumber: appointment.bookingNumber,
                    type: item.type,
                    title: item.title,
                    message: item.message
                };

                // Keep one in-app reminder, even if Push fails.
                const existingNotification =
                    database.notifications.find(notification =>
                        String(notification.appointmentId) ===
                            String(appointment.id) &&
                        notification.type === item.type
                    );

                if (!existingNotification) {
                    createNotification(
                        database,
                        notificationData
                    );
                    changed = true;
                }

                // Retry Push until Firebase accepts a send.
                const sent =
                    await sendPatientPushNotification(
                        appointment,
                        notificationData
                    );

                if (sent) {
                    appointment[item.flag] = true;
                    changed = true;
                } else {
                    console.warn(
                        "Patient reminder Push will be retried:",
                        item.type,
                        appointment.bookingNumber
                    );
                }
            }
        }

        if (changed) {
            const saveResult = await saveDatabase(database);

            if (saveResult === false) {
                console.error(
                    "Patient reminder data could not be saved."
                );
            }
        }
    } catch (error) {
        console.error(
            "Reminder processing error:",
            error
        );
    } finally {
        patientRemindersProcessing = false;
    }
}
// ============================================================
// CLEAN EXPIRED SESSIONS
// ============================================================

function cleanExpiredSessions() {

    const now =
        Date.now();

    const database =
        readDatabase();

    for (
        const [
            token,
            session
        ]
        of doctorSessions
    ) {

        if (
            now >
            session.expiresAt
        ) {

            doctorSessions.delete(
                token
            );

            const doctor =
                database.doctors.find(
                    item =>
                        Number(
                            item.id
                        ) ===
                        Number(
                            session.doctorId
                        )
                );

            if (doctor) {

                doctor.online =
                    false;
            }
        }
    }

    saveDatabase(
        database
    );
}

// ============================================================
// 404
// ============================================================

app.use(
    (req, res) => {

        res
            .status(404)
            .json({

                success: false,

                message:
                    "المسار غير موجود"

            });
    }
);

// ============================================================
// ERROR HANDLER
// ============================================================

app.use(
    (error, req, res, next) => {

        console.error(
            "Server error:",
            error
        );

        res
            .status(500)
            .json({

                success: false,

                message:
                    "حدث خطأ داخلي في السيرفر"

            });
    }
);

// ============================================================
// START SERVER
// ============================================================

async function startServer() {

    try {

        await initializeDatabase();

        // Process reminders once at startup
        processPatientReminders();

        // Reminders every minute
        setInterval(
            processPatientReminders,
            60 * 1000
        );

        // Durable vaccination reminders are retried after restarts and transient FCM failures.
        vaccinationRouter.processDueReminders().catch(error =>
            console.error("Vaccination reminder worker failed:", error.message)
        );
        setInterval(() => {
            vaccinationRouter.processDueReminders().catch(error =>
                console.error("Vaccination reminder worker failed:", error.message)
            );
        }, 60 * 1000);

        // Clean expired doctor sessions hourly
        setInterval(
            cleanExpiredSessions,
            60 * 60 * 1000
        );

        app.listen(
            PORT,
            () => {

                console.log(
                    "================================================"
                );

                console.log(
                    "TABIBK SERVER STARTED"
                );

                console.log(
                    `PORT: ${PORT}`
                );

                console.log(
                    "DATABASE: PostgreSQL"
                );

                console.log(
                    "STATUS: ONLINE 🩺"
                );

                console.log(
                    "================================================"
                );

            }
        );

    } catch (error) {

        console.error(
            "Failed to start TABIBK:",
            error
        );

        process.exit(1);
    }
}

startServer();
