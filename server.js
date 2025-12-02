const express = require('express');
const mysql = require('mysql2');
const multer = require('multer');
const fs = require('fs');
const { parse } = require('csv-parse');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = 3002;

// CORS - Important pour permettre l'accès depuis React
app.use(cors({
    origin: [ 'http://localhost:3002'],
    credentials: true
}));

app.use(express.json());

// Servir les fichiers statiques depuis le dossier 'public'
app.use(express.static(path.join(__dirname, 'public')));

// ✅ Pool MySQL
const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: '', // Votre mot de passe MySQL si nécessaire
    database: 'gestion_anv',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// Test de connexion à la base de données
pool.getConnection((err, connection) => {
    if (err) {
        console.error(' Erreur de connexion MySQL:', err);
        return;
    }
    console.log(' Connecté à MySQL - Base: gestion_anv');
    connection.release();
});

// Configuration Multer pour l'upload de fichiers
const upload = multer({ dest: 'uploads/' });

// Route principale - Servir index.html
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// API - Lister toutes les tables
app.get('/api/tables', (req, res) => {
    pool.query('SHOW TABLES', (err, results) => {
        if (err) {
            console.error('Erreur SHOW TABLES:', err);
            return res.status(500).json({ error: err.message });
        }
        const tables = results.map(r => Object.values(r)[0]);
        res.json(tables);
    });
});

// API - Récupérer les données d'une table
app.get('/api/data/:table', (req, res) => {
    const table = req.params.table;
    // Validation du nom de table pour éviter les injections SQL
    const validTableRegex = /^[a-zA-Z0-9_]+$/;
    if (!validTableRegex.test(table)) {
        return res.status(400).json({ error: 'Nom de table invalide' });
    }
    
    pool.query(`SELECT * FROM \`${table}\` LIMIT 100`, (err, results) => {
        if (err) {
            console.error(`Erreur SELECT ${table}:`, err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results);
    });
});

// API - Supprimer un enregistrement
app.delete('/api/data/:table/:id', (req, res) => {
    const { table, id } = req.params;
    const validTableRegex = /^[a-zA-Z0-9_]+$/;
    if (!validTableRegex.test(table)) {
        return res.status(400).json({ success: false, error: 'Nom de table invalide' });
    }
    
    pool.query(`DELETE FROM \`${table}\` WHERE id = ?`, [id], (err) => {
        if (err) {
            console.error(`Erreur DELETE ${table}:`, err);
            return res.status(500).json({ success: false, error: err.message });
        }
        res.json({ success: true });
    });
});

// API - Import CSV
app.post('/api/import/:table', upload.single('file'), (req, res) => {
    const table = req.params.table;
    const validTableRegex = /^[a-zA-Z0-9_]+$/;
    if (!validTableRegex.test(table)) {
        return res.status(400).json({ success: false, message: 'Nom de table invalide' });
    }
    
    if (!req.file) {
        return res.status(400).json({ success: false, message: 'Aucun fichier fourni' });
    }
    
    const filePath = req.file.path;
    const records = [];

    fs.createReadStream(filePath)
        .pipe(parse({ columns: true, trim: true, skip_empty_lines: true }))
        .on('data', row => records.push(row))
        .on('end', () => {
            if (records.length === 0) {
                fs.unlinkSync(filePath);
                return res.json({ success: false, message: 'CSV vide ou mal formaté' });
            }

            const columns = Object.keys(records[0]).filter(c => c.toLowerCase() !== 'id');
            if (columns.length === 0) {
                fs.unlinkSync(filePath);
                return res.json({ success: false, message: 'Aucune colonne valide trouvée' });
            }

            const placeholders = columns.map(() => '?').join(', ');
            const columnNames = columns.map(c => `\`${c}\``).join(',');

            let insertedCount = 0;
            let errors = [];
            let completed = 0;

            records.forEach((record, index) => {
                const values = columns.map(col => record[col] || null);
                pool.query(
                    `INSERT INTO \`${table}\` (${columnNames}) VALUES (${placeholders})`,
                    values,
                    (err) => {
                        completed++;
                        if (err) {
                            errors.push(`Ligne ${index + 2}: ${err.sqlMessage || err.message}`);
                        } else {
                            insertedCount++;
                        }

                        if (completed === records.length) {
                            fs.unlinkSync(filePath);
                            res.json({
                                success: true,
                                message: ` ${insertedCount} enregistrement(s) importé(s)${errors.length > 0 ? ` avec ${errors.length} erreur(s)` : ''}`,
                                errors: errors.length > 0 ? errors : undefined
                            });
                        }
                    }
                );
            });
        })
        .on('error', err => {
            fs.unlinkSync(filePath);
            console.error('Erreur parsing CSV:', err);
            res.json({ success: false, message: `Erreur de lecture du CSV: ${err.message}` });
        });
});

// API - Export CSV
app.get('/api/export/csv/:table', (req, res) => {
    const table = req.params.table;
    const validTableRegex = /^[a-zA-Z0-9_]+$/;
    if (!validTableRegex.test(table)) {
        return res.status(400).send('Nom de table invalide');
    }
    
    pool.query(`SELECT * FROM \`${table}\``, (err, results) => {
        if (err) {
            console.error(`Erreur export ${table}:`, err);
            return res.status(500).send('Erreur lors de l\'export');
        }
        if (results.length === 0) {
            return res.status(200).send('');
        }
        
        const columns = Object.keys(results[0]);
        const csv = [columns.join(',')]
            .concat(results.map(r => 
                columns.map(c => {
                    const value = r[c] ?? '';
                    // Échapper les guillemets dans les valeurs
                    return `"${String(value).replace(/"/g, '""')}"`;
                }).join(',')
            ))
            .join('\n');
            
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${table}_${Date.now()}.csv"`);
        res.send('\uFEFF' + csv); // BOM UTF-8 pour Excel
    });
});

// Route de santé pour vérifier que l'API fonctionne
app.get('/api/health', (req, res) => {
    res.json({ status: 'OK', message: 'API is running' });
});

// Gestion des erreurs 404
app.use((req, res) => {
    res.status(404).json({ error: 'Route non trouvée' });
});

// Démarrage du serveur
app.listen(PORT, () => {
    console.log(`\n Serveur démarré sur http://localhost:${PORT}`);
    console.log(` Fichiers statiques: ${path.join(__dirname, 'public')}`);
    console.log(` Base de données: gestion_anv\n`);
});

const API_URL = 'http://localhost:3000/api';