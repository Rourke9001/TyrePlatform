def sql_literal(s):
    return "'" + s.replace("'", "''") + "'"
