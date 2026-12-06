const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const userSchema = new Schema({
    username: { type: String, unique: true, required: true, trim: true },
    password: { type: String, required: true, select: false },
    role: {
        type: String,
        enum: ["ADMIN", "USER"],
        default: "USER",
        required: true,
        index: true,
    },
    isActive: { type: Boolean, default: true, required: true },
    authVersion: { type: Number, default: 0, required: true },
  });
  
const User = mongoose.model('User', userSchema, "Users");
  
module.exports = {User}