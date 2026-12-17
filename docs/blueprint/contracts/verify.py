"""Offline fixture smoke tests. Uses only synthetic data and an in-memory database."""
from pathlib import Path
import sqlite3, json, hashlib, unittest
from jsonschema import Draft202012Validator, FormatChecker

root = Path(__file__).resolve().parent
schema = json.loads((root/'event.schema.json').read_text('utf8'))
events = [json.loads(x) for x in (root/'session-S17.jsonl').read_text('utf8').splitlines()]
validate = Draft202012Validator(schema, format_checker=FormatChecker())

class PilotContract(unittest.TestCase):
    def test_normalized(self):
        Draft202012Validator.check_schema(schema)
        self.assertEqual(len(events),10)
        for event in events:
            validate.validate(event)
        self.assertIsNone(events[5]['call'])
        self.assertEqual(events[4]['call'],events[6]['call'])
        self.assertNotEqual(events[6]['call'],events[8]['call'])
        self.assertIsNone(events[8]['exit_code'])

    def test_bad_inputs(self):
        for record in (dict(events[0], prompt='FAKE_MARKER'),
                       dict(events[2], alias='some/private/path'),
                       dict(events[2], target='sensitive'),
                       dict(events[5], call='C3'),
                       dict(events[6], phase='accepted'),
                       dict(events[6], decision_source='user_abort'),
                       dict(events[8], quality='observed'),
                       dict(events[9], phase='passed')):
            self.assertFalse(validate.is_valid(record),record)

    def test_library(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.executescript((root/'storage.sql').read_text('utf8'))
        q=db.execute
        q("INSERT INTO workspace VALUES('W1','Juniper',1,30)")
        q("INSERT INTO session VALUES('W1','S17','L1','fixture','partial','2026-12-17',NULL,'2027-01-16',NULL)")
        previous=None
        for event in events:
            data=json.dumps(event,sort_keys=True,separators=(',',':'))
            digest=hashlib.sha256(((previous or '')+data).encode()).hexdigest()
            args=('W1','S17','L1',event['id'],data,digest,previous)
            q("INSERT INTO event VALUES(?,?,?,?,?,?,?)",args)
            previous=digest
        with self.assertRaises(sqlite3.IntegrityError):
            q("INSERT INTO event VALUES(?,?,?,?,?,?,?)",args)
        with self.assertRaises(sqlite3.IntegrityError):
            q("INSERT INTO event VALUES(?,?,?,?,?,?,?)",('W2',)+args[1:])
        self.assertEqual(q("SELECT id FROM event WHERE ws='W1' AND kind='permission' AND phase='rejected'").fetchall(),[('E07',)])
        q("INSERT INTO sentence VALUES('W1','S17','T1','Profile edit reported')")
        q("INSERT INTO citation VALUES('W1','S17','T1','E04')")
        self.assertEqual(q("SELECT sid FROM library WHERE ws='W1' AND library MATCH 'profile'").fetchall(),[('S17',)])
        q("INSERT INTO review VALUES('W1','R17','S17','base','A','P01','v1','partial','2027-01-16')")
        q("INSERT INTO finding VALUES('W1','R17','F01','privacy.public-fields','F1',18,'high','high','open')")
        q("INSERT INTO finding_event VALUES('W1','R17','F01','S17','E10')")
        q("INSERT INTO patch VALUES('W1','R17','F01','B','p','A','B','preview','2026-12-18')")
        q("INSERT INTO approval VALUES('W1','B','example','2026-12-18',NULL)")
        claim="UPDATE approval SET consumed_at=? WHERE ws='W1' AND pid='B' AND grant_digest='example' AND consumed_at IS NULL AND expires_at>?"
        for expected in (1,0):
            self.assertEqual(q(claim,('2026-12-17','2026-12-17')).rowcount,expected)
        q("INSERT INTO validation VALUES('W1','B','V2','public-fields','B','fixture',1,'passed')")
        self.assertFalse(q("PRAGMA foreign_key_check").fetchall())
        q("DELETE FROM session WHERE ws='W1' AND id='S17'")
        for table in ('event','review','finding','finding_event','sentence','citation','library','patch','approval','validation'):
            self.assertEqual(q('SELECT count(*) FROM '+table).fetchone()[0],0,table)

if __name__ == '__main__':
    unittest.main(verbosity=2)
